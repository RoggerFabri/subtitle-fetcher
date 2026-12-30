package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	subdlAPIBase       = "https://api.subdl.com/api/v1/subtitles"
	subdlDLBase        = "https://dl.subdl.com"
	subdlSearchSpacing = time.Second
	// subdlUnknownTitle is SubDL's answer for a title it doesn't have.
	subdlUnknownTitle = "can't find movie or tv"
	// subdlDownloadLimit is the download host's error for the day's quota.
	subdlDownloadLimit = "api_download_limit_exceeded"
	subdlBurstPause    = 3 * time.Second
)

// --- subdlProvider implements subtitleProvider via the SubDL API. ---

type subdlProvider struct {
	apiKey string
	hc     *http.Client
	base   string // API base URL; tests point it at a local server
	ctx    context.Context
	// SubDL counts searches and downloads separately (2,000 and 50 a day on a
	// free key), so running out of one must not stop the other.
	blocker         dailyBlocker
	gate            requestGate
	downloadBlocker dailyBlocker
	downloadGate    requestGate
}

func newSubDLProvider(apiKey string) *subdlProvider {
	return &subdlProvider{
		apiKey: apiKey,
		hc:     &http.Client{Timeout: 30 * time.Second},
		base:   subdlAPIBase,
	}
}

func (p *subdlProvider) Name() string { return "subdl" }

func (p *subdlProvider) Open() error { return nil }
func (p *subdlProvider) Close()      {}

func (p *subdlProvider) requestContext() context.Context {
	if p.ctx != nil {
		return p.ctx
	}
	return context.Background()
}

func (p *subdlProvider) transientDeadlineAt(now time.Time) (time.Time, bool) {
	until, active := p.gate.deadlineAt(now)
	if download, paused := p.downloadGate.deadlineAt(now); paused && download.After(until) {
		return download, true
	}
	return until, active
}

// searchQueries yields variants in match priority order. Each map is used
// synchronously by the caller before it is updated for the next variant.
func (p *subdlProvider) searchQueries(stem, show, imdbID, mediaType string) iter.Seq[map[string]string] {
	return func(yield func(map[string]string) bool) {
		params := map[string]string{"api_key": p.apiKey, "languages": "EN", "type": "tv"}
		isMovie := mediaType == "movie"
		var numbered bool
		if isMovie {
			params["type"] = "movie"
		} else if season, episode, ok := parseSeasonEpisode(stem); ok && season != 0 {
			numbered = true
			params["season_number"] = strconv.Itoa(season)
			params["episode_number"] = strconv.Itoa(episode)
		}
		if imdbID != "" {
			params["imdb_id"] = "tt" + imdbID
			if !yield(params) {
				return
			}
			delete(params, "imdb_id")
		}
		if !isMovie {
			if title := episodeTitleFromStem(stem); title != "" {
				params["film_name"] = show + " " + title
				if !yield(params) || !numbered {
					return
				}
			}
		}
		params["film_name"] = show
		yield(params)
	}
}

func (p *subdlProvider) FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string) {
	stem := episodeStem(videoPath)
	logResult := func(message string) {
		printMu.Lock()
		fmt.Printf("[subdl] %s: %s\n", filepath.Base(videoPath), message)
		printMu.Unlock()
	}

	var results []map[string]any
	for params := range p.searchQueries(stem, show, imdbID, mediaType) {
		found, err := p.search(params)
		if err != nil {
			logResult("Search failed: " + err.Error())
			return false, providerFailure(err)
		}
		if len(found) > 0 {
			results = found
			break
		}
	}
	if len(results) == 0 {
		logResult("No subtitles found.")
		return false, "none"
	}
	if mediaType == "movie" {
		stem = "" // No episode filtering for movies, including multi-SRT ZIPs.
	}

	// Pick the result that encodes the correct episode: explicit correct
	// episodes first, unnumbered releases only as a fallback for a normal
	// single-episode target, never a differently-numbered episode.
	names := make([]string, len(results))
	for i, r := range results {
		rel, _ := r["release_name"].(string)
		if rel == "" {
			rel, _ = r["name"].(string)
		}
		names[i] = rel
	}
	idx := chooseEpisodeResult(stem, names, keywords)
	if idx < 0 {
		logResult("No result matches the requested episode.")
		return false, "none"
	}
	handle, _ := results[idx]["url"].(string)
	if handle == "" {
		logResult("Selected subtitle has no download path.")
		return false, "error"
	}

	data, err := p.downloadZIP(handle)
	if err != nil {
		logResult("Download failed: " + err.Error())
		return false, providerFailure(err)
	}
	srt, err := extractSRTForStem(data, stem)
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

func (p *subdlProvider) search(params map[string]string) ([]map[string]any, error) {
	return p.searchContext(p.requestContext(), params)
}

func (p *subdlProvider) searchContext(ctx context.Context, params map[string]string) ([]map[string]any, error) {
	if p.blocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}
	u, err := url.Parse(p.base)
	if err != nil {
		return nil, errors.New("invalid search URL")
	}
	q := u.Query()
	for k, v := range params {
		q.Set(k, v)
	}
	u.RawQuery = q.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, errors.New("invalid search request")
	}
	req.Header.Set("Accept", "application/json")

	release, err := p.gate.enter(ctx, subdlSearchSpacing)
	if err != nil {
		return nil, err
	}
	defer release()
	if p.blocker.blocked(time.Now()) {
		return nil, errDailyLimit // An earlier holder may have reached the daily limit.
	}
	resp, err := p.hc.Do(req)
	if err != nil {
		return nil, subdlHTTPError(err, "search request failed")
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusTooManyRequests {
		now := time.Now()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		if isDailyLimit(resp.StatusCode, body) {
			until := resetDeadline(body, now)
			if p.blocker.set(until) {
				fmt.Printf("[subdl] daily limit reached — skipping until %s\n", formatReset(until))
			}
			return nil, errDailyLimit
		}
		return nil, pauseSubDL(&p.gate, "search", resp.Header.Get("Retry-After"), now)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}

	var result struct {
		Status    bool             `json:"status"`
		Error     string           `json:"error"`
		Subtitles []map[string]any `json:"subtitles"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, subdlHTTPError(err, "invalid search response")
	}
	if !result.Status {
		if result.Error == subdlUnknownTitle {
			return nil, nil // SubDL doesn't know this title: an empty result.
		}
		// The error code is a fixed provider token ("rate_limit", …); cap its
		// length so a misbehaving body cannot flood the logs.
		code := strings.TrimSpace(result.Error)
		if len(code) > 64 {
			code = code[:64]
		}
		if code == "" {
			code = "unspecified"
		}
		return nil, fmt.Errorf("API returned an unsuccessful status: %s", code)
	}
	return result.Subtitles, nil
}

// HTTP transport errors may include a URL with credentials. Preserve their
// cancellation/timeout meaning without forwarding provider details.
func subdlHTTPError(err error, message string) error {
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	if providerFailure(err) == "timeout" {
		return context.DeadlineExceeded
	}
	return errors.New(message)
}

func pauseSubDL(gate *requestGate, what, retryAfter string, now time.Time) error {
	until := retryAfterDeadline(retryAfter, now, subdlBurstPause)
	gate.pauseUntil(until)
	fmt.Printf("[subdl] %s rate limited — skipping until %s\n", what, until.UTC().Format(time.RFC3339))
	return errProviderCooling
}

func (p *subdlProvider) SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error) {
	return p.searchSubtitlesContext(p.requestContext(), videoPath, show, keywords, imdbID, mediaType)
}

func (p *subdlProvider) searchSubtitlesContext(ctx context.Context, videoPath, show string, _ []string, imdbID, mediaType string) ([]SubtitleCandidate, error) {
	stem := episodeStem(videoPath)
	seen := map[string]bool{}
	var out []SubtitleCandidate
	for params := range p.searchQueries(stem, show, imdbID, mediaType) {
		results, err := p.searchContext(ctx, params)
		if err != nil {
			return out, err
		}
		for _, r := range results {
			u, _ := r["url"].(string)
			if u == "" || seen[u] {
				continue
			}
			seen[u] = true
			name, _ := r["release_name"].(string)
			if name == "" {
				name, _ = r["name"].(string)
			}
			lang, _ := r["language"].(string)
			if lang == "" {
				lang = "en"
			}
			out = append(out, SubtitleCandidate{Provider: "subdl", Language: lang, Name: name, Format: "srt", Token: "subdl:" + u})
		}
	}
	return out, nil
}

func (p *subdlProvider) downloadZIP(handle string) ([]byte, error) {
	ctx := p.requestContext()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, subdlDLBase+handle, nil)
	if err != nil {
		return nil, errors.New("invalid download request")
	}
	release, err := p.downloadGate.enter(ctx, 0)
	if err != nil {
		return nil, err
	}
	defer release()
	if p.downloadBlocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}
	resp, err := p.hc.Do(req)
	if err != nil {
		return nil, subdlHTTPError(err, "download request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		now, retryAfter := time.Now(), resp.Header.Get("Retry-After")
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		if bytes.Contains(body, []byte(subdlDownloadLimit)) {
			until := retryAfterDeadline(retryAfter, now, time.Until(nextUTCMidnight(now)))
			if p.downloadBlocker.set(until) {
				fmt.Printf("[subdl] daily download limit reached — still searching, no downloads until %s\n", formatReset(until))
			}
			return nil, errDailyLimit
		}
		return nil, pauseSubDL(&p.downloadGate, "download", retryAfter, now)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, subdlHTTPError(err, "could not read download")
	}
	return data, nil
}

func (p *subdlProvider) DownloadCandidate(handle, videoPath string) (string, error) {
	data, err := p.downloadZIP(handle)
	if err != nil {
		return "", err
	}
	srt, err := extractPickedSRT(data, episodeStem(videoPath))
	if err != nil {
		return "", err
	}
	outPath := strings.TrimSuffix(videoPath, filepath.Ext(videoPath)) + ".srt"
	if err := os.WriteFile(outPath, srt, 0o644); err != nil {
		return "", err
	}
	return filepath.Base(outPath), nil
}
