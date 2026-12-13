package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A subtitle search only sees episodes with uploads. Check uniqueness against
// the provider's series catalog instead, including episodes without subtitles.
type indexedEpisode struct{ season, number, featureID int }

type episodeCatalog struct {
	mu      sync.Mutex
	series  int
	expires time.Time
	titles  map[string]indexedEpisode
}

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
	if err := json.NewDecoder(r).Decode(&response); err != nil {
		return nil, err
	}
	var index map[string]indexedEpisode
	for _, row := range response.Data {
		show := row.Attributes
		if show.IMDb != series || !strings.EqualFold(show.Type, "tvshow") {
			continue
		}
		if index != nil {
			return nil, nil
		}
		index = make(map[string]indexedEpisode)
		prefix := `"` + show.Title + `" `
		for _, season := range show.Seasons {
			for _, ep := range season.Episodes {
				title := normalizeTitle(strings.TrimPrefix(ep.Title, prefix))
				entry := indexedEpisode{season.Number, ep.Number, ep.ID}
				if prev, seen := index[title]; seen && prev != entry {
					entry = indexedEpisode{} // ambiguous, even across seasons
				}
				index[title] = entry
			}
		}
	}
	return index, nil
}

// Keep one series for a batch, not a growing cache of the whole library.
func (p *openSubtitlesProvider) episodeByTitle(series int, title string) (indexedEpisode, error) {
	cache := &p.catalog
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if cache.series == series && time.Now().Before(cache.expires) {
		return cache.titles[title], nil
	}
	req, err := http.NewRequest("GET", p.cl.base+"/features?type=tvshow&imdb_id="+strconv.Itoa(series), nil)
	if err != nil {
		return indexedEpisode{}, err
	}
	resp, err := p.cl.do(req)
	if err != nil {
		return indexedEpisode{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return indexedEpisode{}, fmt.Errorf("episode catalog: HTTP %d", resp.StatusCode)
	}
	index, err := readEpisodeIndex(resp.Body, series)
	if err != nil {
		return indexedEpisode{}, err
	}
	cache.series, cache.titles, cache.expires = series, index, time.Now().Add(time.Hour)
	return index[title], nil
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
func numberedSubtitles(rows []map[string]any, stem, imdbID, title string, season, episode int) []map[string]any {
	series, _ := strconv.Atoi(strings.TrimPrefix(imdbID, "tt"))
	title = normalizeTitle(title)
	out := rows[:0]
	for _, row := range rows {
		if !episodeCompatible(stem, attrString(row, "release")) {
			continue
		}
		fd := featureDetails(row)
		if parent := metadataNumber(fd, "parent_imdb_id"); series > 0 && parent > 0 && parent != series {
			continue
		}
		if fd["season_number"] != nil && metadataNumber(fd, "season_number") != season {
			continue
		}
		if fd["episode_number"] != nil && metadataNumber(fd, "episode_number") != episode {
			continue
		}
		if name := resultEpisodeTitle(fd); title != "" && name != "" && name != title {
			continue
		}
		if files, _ := attrs(row)["files"].([]any); len(files) != 1 {
			continue
		}
		out = append(out, row)
	}
	return out
}

// Only the ordered provider loop may start this extra search, after its last
// regular provider misses. Empty outcome means no fallback request was made.
func (p *openSubtitlesProvider) fetchAlternate(videoPath, imdbID string) string {
	stem := strings.TrimSuffix(filepath.Base(videoPath), filepath.Ext(videoPath))
	season, number, ok := parseSeasonEpisode(stem)
	series, err := strconv.Atoi(strings.TrimPrefix(imdbID, "tt"))
	if !ok || season <= 0 || number <= 0 || err != nil || series <= 0 || multiEpisode(stem) || p.blocker.blocked(time.Now()) {
		return ""
	}
	title := normalizeTitle(episodeTitleFromStem(stem))
	if title == "" {
		return ""
	}
	ep, err := p.episodeByTitle(series, title)
	if err != nil {
		return providerFailure(err)
	}
	if ep.featureID <= 0 || ep.season <= 0 || ep.number <= 0 || (ep.season == season && ep.number == number) {
		return ""
	}
	results, err := p.cl.search(map[string]string{"id": strconv.Itoa(ep.featureID), "languages": "en"})
	if err != nil {
		return providerFailure(err)
	}
	best, count := 0, -1
	target := fmt.Sprintf("S%02dE%02d", ep.season, ep.number)
	for _, sub := range results {
		fd := featureDetails(sub)
		files, _ := attrs(sub)["files"].([]any)
		if len(files) != 1 || metadataNumber(fd, "parent_imdb_id") != series || metadataNumber(fd, "feature_id") != ep.featureID ||
			metadataNumber(fd, "season_number") != ep.season || metadataNumber(fd, "episode_number") != ep.number ||
			resultEpisodeTitle(fd) != title || !episodeCompatible(target, attrString(sub, "release")) {
			continue
		}
		if id, ok := fileID(sub); ok && id > 0 && downloadCount(sub) > count {
			best, count = id, downloadCount(sub)
		}
	}
	if best == 0 {
		return "none"
	}
	if _, err = p.DownloadCandidate(strconv.Itoa(best), videoPath); err != nil {
		return providerFailure(err)
	}
	return "downloaded"
}
