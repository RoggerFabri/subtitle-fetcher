package main

import (
	"encoding/json"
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

type wyzieProvider struct {
	apiKey  string
	hc      *http.Client
	base    string // API base URL; tests point it at a local server
	blocker dailyBlocker
}

func newWyzieProvider(apiKey string) *wyzieProvider {
	return &wyzieProvider{apiKey: apiKey, hc: &http.Client{Timeout: 30 * time.Second}, base: wyzieBase}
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

	// Narrow to results that encode the correct episode number, then apply keyword matching.
	candidates := results
	if mediaType == "series" && hasSE && !isSpecial {
		var epMatched []map[string]any
		for _, r := range results {
			rel, _ := r["release"].(string)
			if containsEpisode(rel, season, episode) {
				epMatched = append(epMatched, r)
			}
		}
		if len(epMatched) > 0 {
			candidates = epMatched
		}
	}
	best := candidates[0]
	for _, r := range candidates {
		rel, _ := r["release"].(string)
		if matchesKeywords(rel, keywords) {
			best = r
			break
		}
	}

	rel, _ := best["release"].(string)
	lines = append(lines, fmt.Sprintf("\n  Selected: %s", rel))

	rawURL, _ := best["url"].(string)
	if rawURL == "" {
		lines = append(lines, "\n  No url in response.")
		return flush(false), "none"
	}

	// Ensure SRT format on download URL
	dlURL := rawURL
	if !strings.Contains(dlURL, "format=") {
		sep := "?"
		if strings.Contains(dlURL, "?") {
			sep = "&"
		}
		dlURL += sep + "format=srt&encoding=utf-8"
	}
	lines = append(lines, fmt.Sprintf("\n  Downloading: %s", dlURL))

	resp, err := p.hc.Get(dlURL)
	if err != nil {
		lines = append(lines, fmt.Sprintf("\n  Download failed: %v", err))
		return flush(false), providerFailure(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		lines = append(lines, fmt.Sprintf("\n  Download failed: HTTP %d", resp.StatusCode))
		return flush(false), "error"
	}

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		lines = append(lines, fmt.Sprintf("\n  Read failed: %v", err))
		return flush(false), "error"
	}

	outPath := strings.TrimSuffix(videoPath, filepath.Ext(videoPath)) + ".srt"
	if err := os.WriteFile(outPath, data, 0o644); err != nil {
		lines = append(lines, fmt.Sprintf("\n  Write failed: %v", err))
		return flush(false), "error"
	}

	lines = append(lines, fmt.Sprintf("\n  Saved: %s", filepath.Base(outPath)))
	return flush(true), ""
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
	dlURL := handle
	if !strings.Contains(dlURL, "format=") {
		sep := "?"
		if strings.Contains(dlURL, "?") {
			sep = "&"
		}
		dlURL += sep + "format=srt&encoding=utf-8"
	}
	resp, err := p.hc.Get(dlURL)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("subtitle download failed: HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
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
	resp, err := p.hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("request to %s failed: %w", u.String(), err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode == 400 {
		// Wyzie returns 400 "No subtitles found" instead of 200+empty array.
		return nil, nil
	}
	if resp.StatusCode == 403 || resp.StatusCode == 429 || resp.StatusCode == 503 {
		if isDailyLimit(resp.StatusCode, body) {
			until, ok := parseResetAt(body)
			if !ok {
				until = nextUTCMidnight(time.Now())
			}
			if p.blocker.set(until) {
				fmt.Printf("[wyzie] daily limit reached — skipping until %s\n", formatReset(until))
			}
			return nil, errDailyLimit
		}
		// Wyzie occasionally returns 403 as a transient throttle signal.
		// Wait and retry once before giving up.
		fmt.Printf("[wyzie] server returned %d, waiting 5s and retrying…\n", resp.StatusCode)
		time.Sleep(5 * time.Second)
		req2, _ := http.NewRequest("GET", u.String(), nil)
		req2.Header.Set("Accept", "application/json")
		resp2, err2 := p.hc.Do(req2)
		if err2 != nil {
			return nil, fmt.Errorf("retry request failed: %w", err2)
		}
		defer resp2.Body.Close()
		body, _ = io.ReadAll(resp2.Body)
		if resp2.StatusCode == 400 {
			return nil, nil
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
