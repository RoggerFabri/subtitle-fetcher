package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A subtitle search only sees episodes with uploads. Check uniqueness against
// the provider's series catalog instead, including episodes without subtitles.
type indexedEpisode struct {
	season, number, featureID int
	ambiguous                 bool
}

func (ep indexedEpisode) usable() bool {
	return ep.season > 0 && ep.number > 0 && ep.featureID > 0
}

type catalogFailure struct {
	until time.Time
	err   error
}

type episodeCatalog struct {
	mu       sync.Mutex
	series   int
	expires  time.Time
	titles   map[string]indexedEpisode
	failures map[int]catalogFailure
}

const catalogFailureBackoff = 30 * time.Second

type catalogError string

func (e catalogError) Error() string { return string(e) }

func readEpisodeIndex(r io.Reader, series int) (map[string]indexedEpisode, error) {
	var response struct {
		Data []struct {
			Attributes struct {
				Type    string `json:"feature_type"`
				Title   string `json:"title"`
				IMDb    int    `json:"imdb_id"`
				Seasons []struct {
					Number   int `json:"season_number"`
					Episodes []struct {
						Number int    `json:"episode_number"`
						Title  string `json:"title"`
						ID     int    `json:"feature_id"`
					} `json:"episodes"`
				} `json:"seasons"`
			} `json:"attributes"`
		} `json:"data"`
	}
	decoder := json.NewDecoder(r)
	if err := decoder.Decode(&response); err != nil {
		return nil, err
	}
	switch err := decoder.Decode(&struct{}{}); err {
	case io.EOF:
	case nil:
		return nil, catalogError("catalog_invalid_json")
	default:
		return nil, err
	}
	if len(response.Data) == 0 {
		return nil, catalogError("catalog_empty")
	}
	var index map[string]indexedEpisode
	var usable bool
	for _, row := range response.Data {
		show := row.Attributes
		// The live API omits feature_type when the request already filters
		// type=tvshow (observed 2026-12-14 for imdb_id=426769), so an empty
		// type is the filtered show, not a mismatch.
		if show.IMDb != series || (show.Type != "" && !strings.EqualFold(show.Type, "tvshow")) {
			continue
		}
		if index != nil {
			return nil, catalogError("catalog_series_ambiguous")
		}
		index = make(map[string]indexedEpisode)
		// The live API lowercases the show title but keeps the quoted
		// prefix in episode titles capitalised ("Peppa Pig" Hiccups), so
		// the prefix match must ignore case.
		prefix := `"` + show.Title + `" `
		for _, season := range show.Seasons {
			for _, ep := range season.Episodes {
				title := ep.Title
				if len(title) > len(prefix) && strings.EqualFold(title[:len(prefix)], prefix) {
					title = title[len(prefix):]
				}
				title = normalizeTitle(title)
				if title == "" {
					continue
				}
				entry := indexedEpisode{season: season.Number, number: ep.Number, featureID: ep.ID}
				usable = usable || entry.usable()
				// Even an unusable entry can make a title ambiguous.
				if prev, seen := index[title]; seen && prev != entry {
					entry = indexedEpisode{ambiguous: true}
				}
				index[title] = entry
			}
		}
	}
	if index != nil && !usable {
		return nil, catalogError("catalog_unusable")
	}
	return index, nil
}

// Keep one valid series for a batch. Failed loads use a separate short
// backoff per series so they neither poison nor evict the valid catalog.
func (p *openSubtitlesProvider) episodeByTitle(series int, title string) (indexedEpisode, string, error) {
	cache := &p.catalog
	cache.mu.Lock()
	defer cache.mu.Unlock()

	now := time.Now()
	if cache.series == series && now.Before(cache.expires) {
		fmt.Printf("[opensubtitles] alternate stage=catalog reason=cache_hit series=%d\n", series)
	} else {
		if failure, ok := cache.failures[series]; ok {
			if now.Before(failure.until) {
				return indexedEpisode{}, "error_backoff", failure.err
			}
			delete(cache.failures, series)
		}
		index, err := p.requestEpisodeIndex(series)
		now = time.Now()
		if err != nil {
			for id, failure := range cache.failures {
				if !now.Before(failure.until) {
					delete(cache.failures, id)
				}
			}
			if cache.failures == nil {
				cache.failures = make(map[int]catalogFailure)
			}
			cache.failures[series] = catalogFailure{until: now.Add(catalogFailureBackoff), err: err}
			return indexedEpisode{}, "catalog_failed", err
		}
		cache.series, cache.titles, cache.expires = series, index, now.Add(time.Hour)
	}

	ep, found := cache.titles[title]
	switch {
	case !found:
		return indexedEpisode{}, "title_not_found", nil
	case ep.ambiguous:
		return indexedEpisode{}, "title_ambiguous", nil
	case !ep.usable():
		return indexedEpisode{}, "episode_unusable", nil
	default:
		return ep, "", nil
	}
}

func (p *openSubtitlesProvider) requestEpisodeIndex(series int) (map[string]indexedEpisode, error) {
	req, err := http.NewRequest("GET", p.cl.base+"/features?type=tvshow&imdb_id="+strconv.Itoa(series), nil)
	if err != nil {
		fmt.Printf("[opensubtitles] alternate stage=catalog reason=request_invalid series=%d\n", series)
		return nil, err
	}
	release, err := p.cl.searchGate.enter(req.Context(), osSearchSpacing)
	if err != nil {
		return nil, err
	}
	defer release()
	fmt.Printf("[opensubtitles] alternate stage=catalog reason=request series=%d\n", series)
	resp, err := p.cl.do(req)
	if err != nil {
		fmt.Printf("[opensubtitles] alternate stage=catalog reason=request_failed series=%d outcome=%s\n", series, providerFailure(err))
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Printf("[opensubtitles] alternate stage=catalog reason=http_status series=%d status=%d\n", series, resp.StatusCode)
		return nil, fmt.Errorf("episode catalog: HTTP %d", resp.StatusCode)
	}
	index, err := readEpisodeIndex(resp.Body, series)
	if err == nil && index == nil { // No Tvshow row had the requested IMDb ID.
		err = catalogError("catalog_series_mismatch")
	}
	if err != nil {
		reason, ok := err.(catalogError)
		if !ok {
			reason = "catalog_decode_failed"
		}
		fmt.Printf("[opensubtitles] alternate stage=catalog reason=%s series=%d outcome=%s\n", reason, series, providerFailure(err))
	}
	return index, err
}

// OpenSubtitles represents IMDb IDs numerically, dropping the leading zeroes.
func metadataNumber(fd map[string]any, key string) int {
	switch n := fd[key].(type) {
	case float64:
		if n == float64(int(n)) {
			return int(n)
		}
	case string:
		i, err := strconv.Atoi(n)
		if err == nil {
			return i
		}
	}
	return 0
}

// Only strip a quoted series prefix when it agrees with the parent title.
func resultEpisodeTitle(fd map[string]any) string {
	name, _ := fd["title"].(string)
	if parent, _ := fd["parent_title"].(string); parent != "" {
		name = strings.TrimPrefix(name, `"`+parent+`" `)
	}
	return normalizeTitle(name)
}

// A constrained search can still return a different episode. Reject explicit
// contradictions before ranking results by download count.
func numberedSubtitles(rows []map[string]any, stem, imdbID, title string, season, episode int) ([]map[string]any, numberedRejections) {
	series, _ := strconv.Atoi(strings.TrimPrefix(imdbID, "tt"))
	title = normalizeTitle(title)
	target := parseEpisodeRef(stem)
	out := rows[:0]
	var rejected numberedRejections
	for _, row := range rows {
		if !episodeCompatibleRef(target, parseEpisodeRef(attrString(row, "release"))) {
			rejected.release++
			continue
		}
		fd := featureDetails(row)
		if parent := metadataNumber(fd, "parent_imdb_id"); series > 0 && parent > 0 && parent != series {
			rejected.parent++
			continue
		}
		if fd["season_number"] != nil && metadataNumber(fd, "season_number") != season {
			rejected.season++
			continue
		}
		if fd["episode_number"] != nil && metadataNumber(fd, "episode_number") != episode {
			rejected.episode++
			continue
		}
		if name := resultEpisodeTitle(fd); title != "" && name != "" && name != title {
			rejected.title++
			continue
		}
		files, _ := attrs(row)["files"].([]any)
		if len(files) != 1 {
			rejected.fileCount++
			continue
		}
		if automaticFileID(files) == 0 {
			rejected.fileID++
			continue
		}
		out = append(out, row)
	}
	return out, rejected
}

// Only the ordered provider loop may start this extra search, after its last
// regular provider misses. A valid catalog nonmatch adds no provider attempt.
func (p *openSubtitlesProvider) fetchAlternate(videoPath, imdbID string) string {
	stem := episodeStem(videoPath)
	ref := parseEpisodeRef(stem)
	series, err := strconv.Atoi(strings.TrimPrefix(imdbID, "tt"))
	var ineligible string
	switch {
	case !ref.ok || ref.season <= 0 || ref.episodes[0] <= 0:
		ineligible = "invalid_numbering"
	case ref.multi:
		ineligible = "multiple_episodes"
	case err != nil || series <= 0:
		ineligible = "invalid_series_id"
	case p.blocker.blocked(time.Now()):
		ineligible = "daily_quota"
	}
	if ineligible != "" {
		fmt.Printf("[opensubtitles] alternate stage=eligibility reason=%s series=%d\n", ineligible, series)
		return ""
	}
	title := normalizeTitle(episodeTitleFromStem(stem))
	if title == "" {
		fmt.Printf("[opensubtitles] alternate stage=eligibility reason=missing_local_title series=%d\n", series)
		return ""
	}
	season, number := ref.season, ref.episodes[0]
	ep, reason, err := p.episodeByTitle(series, title)
	if ep.season == season && ep.number == number {
		reason = "same_numbering"
	}
	if reason != "" {
		// Workers run concurrently: put the local episode and decision on
		// the same line rather than relying on adjacent log messages.
		fmt.Printf("[opensubtitles] alternate stage=catalog reason=%s series=%d season=%d episode=%d\n", reason, series, season, number)
		if err != nil {
			return providerFailure(err)
		}
		return ""
	}
	fmt.Printf("[opensubtitles] alternate stage=search reason=numbering_differs series=%d season=%d episode=%d target_season=%d target_episode=%d feature=%d\n",
		series, season, number, ep.season, ep.number, ep.featureID)
	results, err := p.cl.search(map[string]string{"id": strconv.Itoa(ep.featureID), "languages": "en"})
	if err != nil {
		outcome := providerFailure(err)
		fmt.Printf("[opensubtitles] alternate stage=search reason=request_failed series=%d outcome=%s\n", series, outcome)
		return outcome
	}
	if len(results) == 0 {
		fmt.Printf("[opensubtitles] alternate stage=search reason=no_candidates series=%d\n", series)
		return "none"
	}

	best, count, rejected := 0, -1, 0
	target := parseEpisodeRef(fmt.Sprintf("S%02dE%02d", ep.season, ep.number))
	for _, sub := range results {
		fd := featureDetails(sub)
		files, _ := attrs(sub)["files"].([]any)
		if len(files) != 1 || metadataNumber(fd, "parent_imdb_id") != series ||
			metadataNumber(fd, "feature_id") != ep.featureID || metadataNumber(fd, "season_number") != ep.season ||
			metadataNumber(fd, "episode_number") != ep.number || resultEpisodeTitle(fd) != title ||
			!episodeCompatibleRef(target, parseEpisodeRef(attrString(sub, "release"))) {
			rejected++
			continue
		}
		id := automaticFileID(files)
		if id == 0 {
			rejected++
			continue
		}
		if downloads := downloadCount(sub); downloads > count {
			best, count = id, downloads
		}
	}
	if rejected > 0 {
		fmt.Printf("[opensubtitles] alternate stage=search reason=candidate_checks_failed series=%d rejected=%d\n", series, rejected)
	}
	if best == 0 {
		return "none"
	}
	fmt.Printf("[opensubtitles] alternate stage=download reason=candidate_selected series=%d feature=%d\n", series, ep.featureID)
	if _, err = p.DownloadCandidate(strconv.Itoa(best), videoPath); err != nil {
		outcome := providerFailure(err)
		fmt.Printf("[opensubtitles] alternate stage=download reason=failed series=%d outcome=%s\n", series, outcome)
		return outcome
	}
	fmt.Printf("[opensubtitles] alternate stage=download reason=downloaded series=%d\n", series)
	return "downloaded"
}
