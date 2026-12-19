package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const wyzieBase = "https://sub.wyzie.io/search"

// wyzieBurstRetryDelay is the pause before the single burst-limit retry.
// A package var so tests can shorten it without a real sleep.
var wyzieBurstRetryDelay = 5 * time.Second

// wyzieMaxSources caps how many distinct download links one fetch tries.
const wyzieMaxSources = 3

// wyzieRequestSpacing paces every wyzie request (search or download) across
// the parallel fetch workers; bursts drew 429s on 2026-12-19.
const wyzieRequestSpacing = time.Second

// errWyzieEmptyLink: wyzie listed a link whose subtitle no longer exists. The
// download answers 404 "No subtitles found", a verdict on that link only.
var errWyzieEmptyLink = errors.New("subtitle download failed: HTTP 404 (no subtitles found)")

// isNoSubtitlesBody reports whether a 400/404 body is wyzie's explicit empty
// result: "No subtitles found" from search, "No subtitle found" from a dead
// /translate link. Any other body at those codes is a genuine failure.
func isNoSubtitlesBody(body []byte) bool {
	text := strings.ToLower(string(body))
	return strings.Contains(text, "no subtitles found") || strings.Contains(text, "no subtitle found")
}

type wyzieProvider struct {
	apiKey  string
	hc      *http.Client
	base    string // API base URL; tests point it at a local server
	blocker dailyBlocker
	gate    requestGate
	spacing time.Duration // minimum gap between request starts; zero in most tests
}

func newWyzieProvider(apiKey string) *wyzieProvider {
	return &wyzieProvider{apiKey: apiKey, hc: &http.Client{Timeout: 30 * time.Second}, base: wyzieBase, spacing: wyzieRequestSpacing}
}

// do sends one request through the shared gate and reads the whole body
// before releasing it, so queued requests start one spacing apart.
func (p *wyzieProvider) do(req *http.Request) (*http.Response, []byte, error) {
	release, err := p.gate.enter(req.Context(), p.spacing)
	if err != nil {
		return nil, nil, err
	}
	defer release()
	resp, err := p.hc.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	return resp, body, err
}

// wyzieSourceKey identifies the subtitle behind a link. Wyzie's nameless
// /translate rows repeat one source once per English variant (target=English,
// English (Canada), …), so the target does not make a different subtitle.
func wyzieSourceKey(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	q := u.Query()
	q.Del("target")
	u.RawQuery = q.Encode()
	return u.String()
}

// wyzieLabel names a result in the log; translations carry no release name.
func wyzieLabel(release string, row map[string]any) string {
	if release != "" {
		return release
	}
	lang, _ := row["language"].(string)
	where := "link"
	if raw, _ := row["url"].(string); raw != "" {
		if u, err := url.Parse(raw); err == nil {
			where = u.Path
		}
	}
	return fmt.Sprintf("(no release name: %s %s)", lang, where)
}

func (p *wyzieProvider) Name() string { return "wyzie" }
func (p *wyzieProvider) Open() error  { return nil }
func (p *wyzieProvider) Close()       {}

func (p *wyzieProvider) FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string) {
	if imdbID == "" {
		return false, "skipped"
	}

	stem := strings.TrimSuffix(filepath.Base(videoPath), filepath.Ext(videoPath))
	season, episode, hasSE := parseSeasonEpisode(stem)

	// For specials/OVA: no reliable S+E or season=0 — search without season/episode constraints.
	isSpecial := mediaType == "series" && (!hasSE || season == 0)

	var results []map[string]any
	var err error
	if isSpecial {
		results, err = p.search(imdbID, 0, 0, false)
	} else {
		if mediaType == "series" && !hasSE {
			return false, "skipped"
		}
		results, err = p.search(imdbID, season, episode, mediaType == "series")
	}

	lines := []string{}
	flush := func(ok bool) bool {
		printMu.Lock()
		fmt.Printf("[wyzie] %s\n  %d result(s)%s\n", filepath.Base(videoPath), len(results), strings.Join(lines, ""))
		printMu.Unlock()
		return ok
	}

	if err != nil {
		lines = append(lines, fmt.Sprintf("\n  error: %v", err))
		return flush(false), providerFailure(err)
	}
	if len(results) == 0 {
		lines = append(lines, "\n  No subtitles found.")
		return flush(false), "none"
	}

	// Try the results that encode the correct episode, best first: explicit
	// correct episodes, then unnumbered releases only as a fallback for a
	// normal single-episode target, never a differently-numbered episode.
	names := make([]string, len(results))
	for i, r := range results {
		rel, _ := r["release"].(string)
		names[i] = rel
	}
	if mediaType == "movie" {
		stem = ""
	}
	ranked := rankEpisodeResults(stem, names, keywords)
	if len(ranked) == 0 {
		lines = append(lines, "\n  No result matches the requested episode.")
		return flush(false), "none"
	}

	// A link without a subtitle lets the next source try; any other failure
	// is transient (throttle, outage) and stops here so the file is deferred.
	tried := map[string]bool{}
	for _, idx := range ranked {
		rawURL, _ := results[idx]["url"].(string)
		source := wyzieSourceKey(rawURL)
		if rawURL == "" || tried[source] {
			continue
		}
		if len(tried) == wyzieMaxSources {
			break
		}
		tried[source] = true
		lines = append(lines, fmt.Sprintf("\n  Selected: %s", wyzieLabel(names[idx], results[idx])))
		saved, err := p.DownloadCandidate(rawURL, videoPath)
		if errors.Is(err, errWyzieEmptyLink) {
			lines = append(lines, "\n  Link has no subtitle.")
			continue
		}
		if err != nil {
			lines = append(lines, fmt.Sprintf("\n  Download failed: %v", err))
			return flush(false), providerFailure(err)
		}
		lines = append(lines, fmt.Sprintf("\n  Saved: %s", saved))
		return flush(true), ""
	}
	if len(tried) == 0 {
		lines = append(lines, "\n  No url in response.")
	}
	return flush(false), "none"
}

func (p *wyzieProvider) SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error) {
	if imdbID == "" {
		return nil, nil
	}
	stem := strings.TrimSuffix(filepath.Base(videoPath), filepath.Ext(videoPath))
	season, episode, hasSE := parseSeasonEpisode(stem)
	isSpecial := mediaType == "series" && (!hasSE || season == 0)

	var results []map[string]any
	var err error
	if isSpecial {
		results, err = p.search(imdbID, 0, 0, false)
	} else {
		results, err = p.search(imdbID, season, episode, mediaType == "series")
	}
	if err != nil {
		return nil, err
	}

	var out []SubtitleCandidate
	for _, r := range results {
		name, _ := r["release"].(string)
		u, _ := r["url"].(string)
		if u == "" {
			continue
		}
		downloads := 0
		if d, ok := r["downloadCount"].(float64); ok {
			downloads = int(d)
		}
		format := "srt"
		if f, ok := r["format"].(string); ok && f != "" {
			format = f
		}
		lang, _ := r["language"].(string)
		if lang == "" {
			lang = "en"
		}
		out = append(out, SubtitleCandidate{Provider: "wyzie", Language: lang, Name: name, Downloads: downloads, Format: format, Token: "wyzie:" + u})
	}
	return out, nil
}

func (p *wyzieProvider) DownloadCandidate(handle, videoPath string) (string, error) {
	if p.blocker.blocked(time.Now()) {
		return "", errDailyLimit
	}
	dlURL := handle
	if !strings.Contains(dlURL, "format=") {
		sep := "?"
		if strings.Contains(dlURL, "?") {
			sep = "&"
		}
		dlURL += sep + "format=srt&encoding=utf-8"
	}
	req, err := http.NewRequest(http.MethodGet, dlURL, nil)
	if err != nil {
		return "", err
	}
	resp, data, err := p.do(req)
	if err != nil {
		return "", err
	}
	if resp.StatusCode == http.StatusTooManyRequests && isDailyLimit(resp.StatusCode, data) {
		p.blocker.set(resetDeadline(data, time.Now()))
		return "", errDailyLimit
	}
	if resp.StatusCode == http.StatusNotFound && isNoSubtitlesBody(data) {
		return "", errWyzieEmptyLink
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("subtitle download failed: HTTP %d", resp.StatusCode)
	}
	outPath := strings.TrimSuffix(videoPath, filepath.Ext(videoPath)) + ".srt"
	if err := os.WriteFile(outPath, data, 0o644); err != nil {
		return "", err
	}
	return filepath.Base(outPath), nil
}

func (p *wyzieProvider) search(imdbID string, season, episode int, hasSE bool) ([]map[string]any, error) {
	if p.blocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}
	u, _ := url.Parse(p.base)
	q := u.Query()
	q.Set("id", "tt"+imdbID)
	q.Set("language", "en")
	q.Set("format", "srt")
	q.Set("key", p.apiKey)
	if hasSE {
		q.Set("season", fmt.Sprintf("%d", season))
		q.Set("episode", fmt.Sprintf("%d", episode))
	}
	u.RawQuery = q.Encode()

	maskURL := u.String()
	if strings.Contains(maskURL, "key=") {
		maskURL = strings.Replace(maskURL, p.apiKey, "***", 1)
	}
	fmt.Printf("[wyzie] api call: GET %s\n", maskURL)

	req, _ := http.NewRequest("GET", u.String(), nil)
	req.Header.Set("Accept", "application/json")
	resp, body, err := p.do(req)
	if err != nil {
		return nil, fmt.Errorf("request to %s failed: %w", u.String(), err)
	}
	if resp.StatusCode == 400 || resp.StatusCode == 404 {
		// Wyzie answers an empty result with 400/404 plus an explicit
		// "No subtitles found" body; anything else there is a real error.
		if isNoSubtitlesBody(body) {
			return nil, nil
		}
		return nil, fmt.Errorf("search failed %d (url=%s): %s", resp.StatusCode, maskURL, body)
	}
	if resp.StatusCode == 403 || resp.StatusCode == 429 || resp.StatusCode == 503 {
		if isDailyLimit(resp.StatusCode, body) {
			until := resetDeadline(body, time.Now())
			if p.blocker.set(until) {
				fmt.Printf("[wyzie] daily limit reached — skipping until %s\n", formatReset(until))
			}
			return nil, errDailyLimit
		}
		// Wyzie occasionally returns 403 as a transient throttle signal.
		// Wait and retry once before giving up.
		fmt.Printf("[wyzie] server returned %d, waiting %s and retrying…\n", resp.StatusCode, wyzieBurstRetryDelay)
		time.Sleep(wyzieBurstRetryDelay)
		req2, _ := http.NewRequest("GET", u.String(), nil)
		req2.Header.Set("Accept", "application/json")
		resp2, body2, err2 := p.do(req2)
		if err2 != nil {
			return nil, fmt.Errorf("retry request failed: %w", err2)
		}
		body = body2
		if isDailyLimit(resp2.StatusCode, body) {
			// The daily limit can surface on the response after a burst retry.
			until := resetDeadline(body, time.Now())
			if p.blocker.set(until) {
				fmt.Printf("[wyzie] daily limit reached — skipping until %s\n", formatReset(until))
			}
			return nil, errDailyLimit
		}
		if resp2.StatusCode == 400 || resp2.StatusCode == 404 {
			if isNoSubtitlesBody(body) {
				return nil, nil
			}
		}
		if resp2.StatusCode < 200 || resp2.StatusCode >= 300 {
			return nil, fmt.Errorf("search failed %d (url=%s): %s", resp2.StatusCode, maskURL, body)
		}
	} else if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("search failed %d (url=%s): %s", resp.StatusCode, maskURL, body)
	}

	var results []map[string]any
	if err := json.Unmarshal(body, &results); err != nil {
		return nil, fmt.Errorf("decode failed (url=%s, body=%q): %w", u.String(), truncate(string(body), 200), err)
	}
	return results, nil
}
