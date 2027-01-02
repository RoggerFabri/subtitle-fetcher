package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	subsourceBase           = "https://api.subsource.net/api/v1"
	subsourceRequestSpacing = time.Second // 60 requests a minute on a free key
	subsourceBurstPause     = 60 * time.Second
	// subsourceMaxLinks caps how many download links one fetch tries.
	subsourceMaxLinks = 3
	// subsourceMaxPages caps pagination so a misbehaving "pages" cannot loop.
	subsourceMaxPages = 5
)

// errSubsourceEmptyLink: SubSource listed a subtitle whose download is gone.
// A verdict on that link only; the next ranked link may still work.
var errSubsourceEmptyLink = errors.New("subtitle download failed: HTTP 404 (no subtitles found)")

// epMemberRe reads the "Ep23" / "Ep.23" member token SubSource packs use —
// a token parseEpisodeRef deliberately does not read. The ZIP belongs to the
// season entry that was searched, so the member's episode number alone
// identifies it.
var epMemberRe = regexp.MustCompile(`(?i)(?:^|[^0-9A-Za-z])EP\.?(\d{1,4})(?:[^0-9]|$)`)

// --- subsourceProvider implements subtitleProvider via the SubSource API. ---

type subsourceProvider struct {
	apiKey  string
	hc      *http.Client
	base    string // API base URL; tests point it at a local server
	blocker dailyBlocker
	gate    requestGate
	spacing time.Duration // minimum gap between request starts; zero in most tests
	ctx     context.Context
}

func newSubSourceProvider(apiKey string) *subsourceProvider {
	return &subsourceProvider{
		apiKey:  apiKey,
		hc:      &http.Client{Timeout: 30 * time.Second},
		base:    subsourceBase,
		spacing: subsourceRequestSpacing,
	}
}

func (p *subsourceProvider) Name() string { return "subsource" }
func (p *subsourceProvider) Open() error  { return nil }
func (p *subsourceProvider) Close()       {}

func (p *subsourceProvider) quotaDeadlineAt(now time.Time) (time.Time, bool) {
	return p.blocker.deadlineAt(now)
}

func (p *subsourceProvider) requestContext() context.Context {
	if p.ctx != nil {
		return p.ctx
	}
	return context.Background()
}

// do sends one request through the shared gate and reads the whole body
// before releasing it. Rate limits are handled here for search and download
// alike: a daily quota blocks the provider until its reset, a burst pause
// holds the gate for the provider's Retry-After.
func (p *subsourceProvider) do(req *http.Request) (*http.Response, []byte, error) {
	release, err := p.gate.enter(req.Context(), p.spacing)
	if err != nil {
		return nil, nil, err
	}
	defer release()
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-API-Key", p.apiKey)
	resp, err := p.hc.Do(req)
	if err != nil {
		return nil, nil, subsourceHTTPError(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, nil, subsourceHTTPError(err)
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		now := time.Now()
		if isDailyLimit(resp.StatusCode, body) {
			until := resetDeadline(body, now)
			if p.blocker.set(until) {
				fmt.Printf("[subsource] daily limit reached — skipping until %s\n", formatReset(until))
			}
			return nil, nil, errDailyLimit
		}
		until := retryAfterDeadline(resp.Header.Get("Retry-After"), now, subsourceBurstPause)
		p.gate.pauseUntil(until)
		fmt.Printf("[subsource] rate limited — skipping until %s\n", formatReset(until))
		return nil, nil, errProviderCooling
	}
	return resp, body, nil
}

// Transport errors may include the request URL. Preserve their
// cancellation/timeout meaning without forwarding provider details.
func subsourceHTTPError(err error) error {
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	var network net.Error
	if errors.As(err, &network) && network.Timeout() {
		return context.DeadlineExceeded
	}
	return errors.New("subsource request failed")
}

func (p *subsourceProvider) get(path string, query url.Values) ([]byte, error) {
	u, err := url.Parse(p.base + path)
	if err != nil {
		return nil, errors.New("invalid request URL")
	}
	u.RawQuery = query.Encode()
	req, err := http.NewRequestWithContext(p.requestContext(), http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, errors.New("invalid request")
	}
	resp, body, err := p.do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

// searchMovies returns the season entries for one show: by IMDb id when
// known, else a text search filtered to titles containing the show name
// (SubSource's text search is fuzzy — "pj masks" returns "The Mask").
// season: -1 movie (first entry), 0 specials (S0 entry preferred, else the
// only one), >0 exact match, -2 unknown season (only a single entry, never
// a guess between seasons).
func (p *subsourceProvider) searchMovies(imdbID, show string, season int) ([]map[string]any, error) {
	if p.blocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}
	q := url.Values{}
	if imdbID != "" {
		q.Set("searchType", "imdb")
		q.Set("imdb", "tt"+imdbID)
	} else {
		q.Set("searchType", "text")
		q.Set("q", show)
	}
	body, err := p.get("/movies/search", q)
	if err != nil {
		return nil, err
	}
	var result struct {
		Success bool             `json:"success"`
		Data    []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, errors.New("invalid search response")
	}
	if !result.Success {
		return nil, nil
	}
	entries := result.Data
	if imdbID == "" {
		want := strings.ToLower(strings.TrimSpace(show))
		kept := make([]map[string]any, 0, len(entries))
		for _, e := range entries {
			title, _ := e["title"].(string)
			if strings.Contains(strings.ToLower(title), want) {
				kept = append(kept, e)
			}
		}
		entries = kept
	}
	return selectSeasonEntry(entries, season), nil
}

func selectSeasonEntry(entries []map[string]any, season int) []map[string]any {
	if len(entries) == 0 {
		return nil
	}
	if season < 0 { // movie, or an unknown season with a single entry
		if season == -1 || len(entries) == 1 {
			return entries[:1]
		}
		return nil
	}
	for _, e := range entries {
		if s, ok := e["season"].(float64); ok && int(s) == season {
			return []map[string]any{e}
		}
	}
	if len(entries) == 1 { // specials with no S0 entry
		return entries
	}
	return nil
}

// fetchRows returns every english row of one season entry, following
// pagination. The language filter is re-checked client-side: SubSource's
// server filter answers zero rows on a spelling it does not know, so a row
// that arrives under another language must never be offered.
func (p *subsourceProvider) fetchRows(movieID int) ([]map[string]any, error) {
	if p.blocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}
	var rows []map[string]any
	for page := 1; page <= subsourceMaxPages; page++ {
		q := url.Values{}
		q.Set("movieId", strconv.Itoa(movieID))
		q.Set("language", "english")
		q.Set("page", strconv.Itoa(page))
		body, err := p.get("/subtitles", q)
		if err != nil {
			return nil, err
		}
		var result struct {
			Success    bool             `json:"success"`
			Data       []map[string]any `json:"data"`
			Pagination struct {
				Pages int `json:"pages"`
			} `json:"pagination"`
		}
		if err := json.Unmarshal(body, &result); err != nil {
			return nil, errors.New("invalid subtitle response")
		}
		if !result.Success {
			return nil, errors.New("invalid subtitle response")
		}
		for _, r := range result.Data {
			lang, _ := r["language"].(string)
			if strings.EqualFold(lang, "english") {
				rows = append(rows, r)
			}
		}
		if page >= result.Pagination.Pages {
			break
		}
	}
	return rows, nil
}

func (p *subsourceProvider) downloadZIP(subtitleID int) ([]byte, error) {
	u, err := url.Parse(fmt.Sprintf("%s/subtitles/%d/download", p.base, subtitleID))
	if err != nil {
		return nil, errors.New("invalid request URL")
	}
	req, err := http.NewRequestWithContext(p.requestContext(), http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, errors.New("invalid request")
	}
	resp, body, err := p.do(req)
	if err != nil {
		return nil, err
	}
	// A listed row whose subtitle is gone is a verdict on that link only;
	// the caller tries the next ranked one.
	if resp.StatusCode == http.StatusNotFound {
		return nil, errSubsourceEmptyLink
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

// releaseName is the row's first release-info string: the only place an
// episode number lives for season-level searches.
func releaseName(row map[string]any) string {
	list, _ := row["releaseInfo"].([]any)
	for _, item := range list {
		if s, ok := item.(string); ok && s != "" {
			return s
		}
	}
	return ""
}

func rowID(row map[string]any) int {
	id, _ := row["subtitleId"].(float64)
	return int(id)
}

func (p *subsourceProvider) FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string) {
	stem := episodeStem(videoPath)
	logResult := func(message string) {
		printMu.Lock()
		fmt.Printf("[subsource] %s: %s\n", filepath.Base(videoPath), message)
		printMu.Unlock()
	}

	season, _, hasSE := parseSeasonEpisode(stem)
	selSeason := -2 // unknown season
	switch {
	case mediaType == "movie":
		selSeason = -1
	case hasSE:
		selSeason = season
	}
	entries, err := p.searchMovies(imdbID, show, selSeason)
	if err != nil {
		logResult("Search failed: " + err.Error())
		return false, providerFailure(err)
	}
	if len(entries) == 0 {
		logResult("No subtitles found.")
		return false, "none"
	}
	movieID := 0
	if v, ok := entries[0]["movieId"].(float64); ok {
		movieID = int(v)
	}
	if movieID == 0 {
		logResult("Title entry has no id.")
		return false, "error"
	}

	rows, err := p.fetchRows(movieID)
	if err != nil {
		logResult("Search failed: " + err.Error())
		return false, providerFailure(err)
	}
	if len(rows) == 0 {
		logResult("No subtitles found.")
		return false, "none"
	}

	names := make([]string, len(rows))
	for i, r := range rows {
		names[i] = releaseName(r)
	}
	if mediaType == "movie" {
		stem = "" // No episode filtering for movies, including multi-SRT ZIPs.
	}
	ranked := rankEpisodeResults(stem, names, keywords)
	if len(ranked) == 0 {
		logResult("No result matches the requested episode.")
		return false, "none"
	}

	tried := map[int]bool{}
	for _, idx := range ranked {
		id := rowID(rows[idx])
		if id == 0 || tried[id] {
			continue
		}
		if len(tried) == subsourceMaxLinks {
			break
		}
		tried[id] = true
		if name := names[idx]; name != "" {
			logResult("Selected: " + name)
		}
		data, err := p.downloadZIP(id)
		if errors.Is(err, errSubsourceEmptyLink) {
			logResult("Link has no subtitle.")
			continue
		}
		if err != nil {
			logResult("Download failed: " + err.Error())
			return false, providerFailure(err)
		}
		srt, err := extractSubsourceSRT(data, stem)
		if err != nil {
			logResult("Could not extract a matching subtitle.")
			return false, "error"
		}
		outPath := strings.TrimSuffix(videoPath, filepath.Ext(videoPath)) + ".srt"
		if err := os.WriteFile(outPath, srt, 0o644); err != nil {
			logResult("Could not save subtitle.")
			return false, "error"
		}
		logResult("Saved subtitle.")
		return true, ""
	}
	logResult("No downloadable result.")
	return false, "none"
}

// SearchSubtitles feeds the interactive picker. SubSource searches anchor on
// the IMDb id like wyzie's: without one there is no season-level entry to
// search, so the picker offers nothing rather than a fuzzy title guess.
func (p *subsourceProvider) SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error) {
	if imdbID == "" {
		return nil, nil
	}
	stem := episodeStem(videoPath)
	season, _, hasSE := parseSeasonEpisode(stem)
	selSeason := -2
	switch {
	case mediaType == "movie":
		selSeason = -1
	case hasSE:
		selSeason = season
	}
	entries, err := p.searchMovies(imdbID, show, selSeason)
	if err != nil || len(entries) == 0 {
		return nil, err
	}
	movieID := 0
	if v, ok := entries[0]["movieId"].(float64); ok {
		movieID = int(v)
	}
	if movieID == 0 {
		return nil, nil
	}
	rows, err := p.fetchRows(movieID)
	if err != nil {
		return nil, err
	}
	var out []SubtitleCandidate
	for _, r := range rows {
		id := rowID(r)
		if id == 0 {
			continue
		}
		lang, _ := r["language"].(string)
		downloads := 0
		if d, ok := r["downloads"].(float64); ok {
			downloads = int(d)
		}
		out = append(out, SubtitleCandidate{
			Provider:  "subsource",
			Language:  subsourceLanguage(lang),
			Name:      releaseName(r),
			Downloads: downloads,
			Format:    "srt",
			Token:     "subsource:" + strconv.Itoa(id),
		})
	}
	return out, nil
}

// DownloadCandidate downloads the picker's pick and saves it next to the
// video. The handle is the row's subtitleId; the download is a ZIP, so the
// archive decides which member the episode takes (extractSubsourceSRT).
func (p *subsourceProvider) DownloadCandidate(handle, videoPath string) (string, error) {
	id, err := strconv.Atoi(strings.TrimSpace(handle))
	if err != nil || id <= 0 {
		return "", errors.New("invalid subtitle id")
	}
	data, err := p.downloadZIP(id)
	if err != nil {
		return "", err
	}
	srt, err := extractSubsourceSRT(data, episodeStem(videoPath))
	if err != nil {
		return "", err
	}
	outPath := strings.TrimSuffix(videoPath, filepath.Ext(videoPath)) + ".srt"
	if err := os.WriteFile(outPath, srt, 0o644); err != nil {
		return "", err
	}
	return filepath.Base(outPath), nil
}

// subsourceLanguage maps SubSource's spelled-out language names to ISO
// 639-1. Unknown names keep their first word (before "_"), so a language the
// map does not know still shows something readable instead of "und".
func subsourceLanguage(name string) string {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "english":
		return "en"
	case "german":
		return "de"
	case "french":
		return "fr"
	case "spanish":
		return "es"
	case "italian":
		return "it"
	case "dutch":
		return "nl"
	case "portuguese":
		return "pt"
	case "russian":
		return "ru"
	case "":
		return "und"
	}
	word, _, _ := strings.Cut(strings.ToLower(name), "_")
	return word
}

// extractSubsourceSRT returns the .srt member matching the stem's episode.
// Members are matched on parseEpisodeRef first and the pack's "EpNN" token
// second (see epMemberRe); the ZIP belongs to the searched season, so the
// member's episode number alone identifies it. An unnumbered target (movie,
// or a single unnumbered pack) takes the first member.
func extractSubsourceSRT(data []byte, stem string) ([]byte, error) {
	r, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	target := parseEpisodeRef(stem)
	var chosen, first *zip.File
	count := 0
	for _, f := range r.File {
		if !strings.EqualFold(filepath.Ext(f.Name), ".srt") {
			continue
		}
		count++
		if first == nil {
			first = f
		}
		if !target.ok {
			chosen = f
			break
		}
		base := filepath.Base(f.Name)
		match := false
		if ref := parseEpisodeRef(base); ref.ok {
			match = episodeCompatibleRef(target, ref)
		} else if m := epMemberRe.FindStringSubmatch(base); m != nil {
			ep, _ := strconv.Atoi(m[1])
			match = len(target.episodes) == 1 && target.episodes[0] == ep
		}
		if match {
			if chosen != nil {
				return nil, fmt.Errorf("multiple subtitles match this episode")
			}
			chosen = f
		}
	}
	if chosen == nil && count == 1 {
		// A lone member stands in only when no parser reads an episode from
		// it: a member naming a different episode must never be written as
		// the target's subtitle (the shared extractSRTForStem rule).
		base := filepath.Base(first.Name)
		if !parseEpisodeRef(base).ok && epMemberRe.FindStringSubmatch(base) == nil {
			chosen = first
		}
	}
	if chosen == nil {
		return nil, fmt.Errorf("no matching .srt file in ZIP")
	}
	rc, err := chosen.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}
