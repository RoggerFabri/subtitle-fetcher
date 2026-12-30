package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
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
	apiBase       = "https://api.opensubtitles.com/api/v1"
	appName       = "SubtitleFetcher v1.0"
	osHTTPTimeout = 30 * time.Second
	// The API allows 5 requests a second; this leaves room for downloads.
	osSearchSpacing = 300 * time.Millisecond
)

type client struct {
	hc       *http.Client
	base     string // API base URL; tests point it at a local server
	apiKey   string
	username string
	password string
	token    string
	// blocker, when set, records a download-quota deadline so later calls
	// skip the HTTP round trip entirely until the quota resets.
	blocker      *dailyBlocker
	searchGate   requestGate // shared by every worker's searches
	downloadGate requestGate
	quota        downloadQuota // guarded by mu
	mu           sync.Mutex
}

func newClient(apiKey, username, password string) *client {
	return &client{
		hc:       &http.Client{Timeout: osHTTPTimeout},
		base:     apiBase,
		apiKey:   apiKey,
		username: username,
		password: password,
	}
}

// osRetryDelay is the default cooldown and the maximum inline transfer wait.
// A package var so tests can shorten it without a real sleep.
var osRetryDelay = 10 * time.Second

func jsonBody(v any) *bytes.Reader {
	b, _ := json.Marshal(v)
	return bytes.NewReader(b)
}

func (c *client) authToken() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.token
}

func (c *client) do(req *http.Request) (*http.Response, error) {
	return c.doWithToken(req, c.authToken())
}

func (c *client) doWithToken(req *http.Request, token string) (*http.Response, error) {
	req.Header.Set("Api-Key", c.apiKey)
	req.Header.Set("User-Agent", appName)
	req.Header.Set("Content-Type", "application/json")
	// Without it, POST /download answers with an HTML 503 page.
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return c.hc.Do(req)
}

// retryable recognizes temporary throttling or upstream failure statuses.
func retryable(code int) bool {
	return code == 429 || code == 503 || code == 502 || code == 504
}

// withRetry calls doReq, and if the response status is retryable, waits and tries once more.
func withRetry(ctx context.Context, label string, doReq func() (*http.Response, error)) (*http.Response, error) {
	resp, err := doReq()
	if err != nil {
		return nil, err
	}
	if retryable(resp.StatusCode) {
		resp.Body.Close()
		fmt.Printf("  %s — server returned %d, waiting %s and retrying…\n", label, resp.StatusCode, osRetryDelay)
		if err := waitOpenSubtitlesRetry(ctx, osRetryDelay); err != nil {
			return nil, err
		}
		return doReq()
	}
	return resp, nil
}

func (c *client) login() error {
	return c.loginContext(context.Background())
}

func (c *client) loginContext(ctx context.Context) error {
	payload := map[string]string{"username": c.username, "password": c.password}

	doReq := func() (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/login", jsonBody(payload))
		if err != nil {
			return nil, err
		}
		// Login never needs the existing token, which may have just expired.
		return c.doWithToken(req, "")
	}

	resp, err := withRetry(ctx, "login", doReq)
	if err != nil {
		return safeOpenSubtitlesError("login", "request failed", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("opensubtitles login returned HTTP %d", resp.StatusCode)
	}

	var result struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return safeOpenSubtitlesError("login", "invalid response", err)
	}
	c.mu.Lock()
	c.token = result.Token
	c.mu.Unlock()
	return nil
}

func (c *client) logout() {
	req, _ := http.NewRequest("DELETE", c.base+"/logout", nil)
	resp, err := c.do(req)
	if err == nil {
		resp.Body.Close()
	}
}

func (c *client) search(params map[string]string) ([]map[string]any, error) {
	// Held through a throttled retry too, so queued searches wait it out.
	release, err := c.searchGate.enter(context.Background(), osSearchSpacing)
	if err != nil {
		return nil, err
	}
	defer release()

	u, _ := url.Parse(c.base + "/subtitles")
	q := u.Query()
	for k, v := range params {
		q.Set(k, v)
	}
	u.RawQuery = q.Encode()

	fmt.Printf("[opensubtitles] api call: GET %s\n", u.String())

	doReq := func() (*http.Response, error) {
		req, _ := http.NewRequest("GET", u.String(), nil)
		return c.do(req)
	}

	resp, err := withRetry(context.Background(), "search", doReq)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == 401 {
		resp.Body.Close()
		if err := c.login(); err != nil {
			return nil, fmt.Errorf("re-login failed: %w", err)
		}
		resp, err = doReq()
		if err != nil {
			return nil, err
		}
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 200))
		return nil, fmt.Errorf("search failed %d: %s", resp.StatusCode, data)
	}

	var result struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return result.Data, nil
}

// The endpoint's download counters are left out on purpose: they said 0 of 20
// left while /download still had 34 of 100. downloadQuota has the real ones.
type userInfo struct {
	UserID int    `json:"user_id"`
	Level  string `json:"level"`
	VIP    bool   `json:"vip"`
}

func (c *client) getUser() (*userInfo, error) {
	req, _ := http.NewRequest("GET", c.base+"/infos/user", nil)
	resp, err := withRetry(context.Background(), "user", func() (*http.Response, error) { return c.do(req) })
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 200))
		return nil, fmt.Errorf("user info failed %d: %s", resp.StatusCode, data)
	}
	var result struct {
		Data userInfo `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result.Data, nil
}

// --- Response field accessors (encode OpenSubtitles JSON shape) ---

func attrs(sub map[string]any) map[string]any {
	a, _ := sub["attributes"].(map[string]any)
	return a
}

func featureDetails(sub map[string]any) map[string]any {
	a := attrs(sub)
	if a == nil {
		return nil
	}
	fd, _ := a["feature_details"].(map[string]any)
	return fd
}

func attrString(sub map[string]any, key string) string {
	a := attrs(sub)
	if a == nil {
		return ""
	}
	v, _ := a[key].(string)
	return v
}

func downloadCount(sub map[string]any) int {
	a := attrs(sub)
	if a == nil {
		return 0
	}
	switch v := a["download_count"].(type) {
	case float64:
		return int(v)
	case int:
		return v
	}
	return 0
}

func fileID(sub map[string]any) (int, bool) {
	a := attrs(sub)
	if a == nil {
		return 0, false
	}
	files, _ := a["files"].([]any)
	if len(files) == 0 {
		return 0, false
	}
	file, _ := files[0].(map[string]any)
	if file == nil {
		return 0, false
	}
	switch v := file["file_id"].(type) {
	case float64:
		return int(v), true
	case int:
		return v, true
	}
	return 0, false
}

func matchesShow(sub map[string]any, keywords []string) bool {
	fd := featureDetails(sub)
	title := ""
	if fd != nil {
		title, _ = fd["title"].(string)
	}
	text := strings.ToLower(attrString(sub, "release") + " " + title)
	for _, kw := range keywords {
		if strings.Contains(text, kw) {
			return true
		}
	}
	return false
}

// --- openSubtitlesProvider implements subtitleProvider ---

type openSubtitlesProvider struct {
	username, password, apiKey string
	ctx                        context.Context
	cl                         *client
	blocker                    dailyBlocker
	catalog                    episodeCatalog
	mu                         sync.Mutex
}

func newOpenSubtitlesProvider(username, password, apiKey string) *openSubtitlesProvider {
	return &openSubtitlesProvider{username: username, password: password, apiKey: apiKey}
}

func (p *openSubtitlesProvider) Name() string { return "opensubtitles" }

func (p *openSubtitlesProvider) Open() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.cl != nil && p.cl.authToken() != "" {
		return nil // reuse existing session
	}
	p.cl = newClient(p.apiKey, p.username, p.password)
	p.cl.blocker = &p.blocker
	return p.cl.login()
}

// Close is a no-op — the session is kept alive between requests (token valid 24 h).
// Call Logout to explicitly end the session.
func (p *openSubtitlesProvider) Close() {}

func (p *openSubtitlesProvider) Logout() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.cl != nil {
		p.cl.logout()
		p.cl = nil
	}
}

func (p *openSubtitlesProvider) SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error) {
	if p.blocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}
	stem := episodeStem(videoPath)
	season, episode, hasSE := parseSeasonEpisode(stem)
	epTitle := episodeTitleFromStem(stem)

	var all []map[string]any
	seen := map[int]bool{}

	collect := func(res []map[string]any) {
		for _, r := range res {
			fid, ok := fileID(r)
			if !ok || seen[fid] {
				continue
			}
			seen[fid] = true
			all = append(all, r)
		}
	}

	if mediaType == "movie" {
		if imdbID != "" {
			res, _ := p.cl.search(map[string]string{"imdb_id": imdbID, "languages": "en"})
			collect(filterByShow(res, keywords, ""))
		}
		res, _ := p.cl.search(map[string]string{"query": show, "languages": "en"})
		collect(filterByShow(res, keywords, ""))
	} else if hasSE {
		if imdbID != "" {
			res, _ := p.cl.search(map[string]string{"parent_imdb_id": imdbID, "season_number": strconv.Itoa(season), "episode_number": strconv.Itoa(episode), "languages": "en"})
			collect(res)
		}
		if epTitle != "" {
			res1, _ := p.cl.search(map[string]string{"query": show + " " + epTitle, "languages": "en", "season_number": strconv.Itoa(season), "episode_number": strconv.Itoa(episode)})
			collect(filterByShow(res1, keywords, imdbID))
		}
		res2, _ := p.cl.search(map[string]string{"query": show, "languages": "en", "season_number": strconv.Itoa(season), "episode_number": strconv.Itoa(episode)})
		collect(filterByShow(res2, keywords, imdbID))
	} else {
		// specials / no S+E: broad search by show name
		if imdbID != "" {
			res, _ := p.cl.search(map[string]string{"parent_imdb_id": imdbID, "languages": "en"})
			collect(res)
		}
		res, _ := p.cl.search(map[string]string{"query": show, "languages": "en"})
		collect(filterByShow(res, keywords, imdbID))
	}

	var out []SubtitleCandidate
	for _, r := range all {
		fid, ok := fileID(r)
		if !ok {
			continue
		}
		out = append(out, SubtitleCandidate{
			Provider:  "opensubtitles",
			Language:  attrString(r, "language"),
			Name:      attrString(r, "release"),
			Downloads: downloadCount(r),
			Format:    "srt",
			Token:     fmt.Sprintf("opensubtitles:%d", fid),
		})
	}
	return out, nil
}

func (p *openSubtitlesProvider) DownloadCandidate(handle, videoPath string) (string, error) {
	if p.blocker.blocked(time.Now()) {
		return "", errDailyLimit
	}
	fid, err := strconv.Atoi(handle)
	if err != nil {
		return "", fmt.Errorf("invalid file id: %w", err)
	}
	ctx := p.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	p.mu.Lock()
	cl := p.cl
	p.mu.Unlock()
	data, err := cl.download(ctx, fid, &p.blocker)
	if err != nil {
		return "", err
	}
	outPath := strings.TrimSuffix(videoPath, filepath.Ext(videoPath)) + ".srt"
	if err := os.WriteFile(outPath, data, 0o644); err != nil {
		return "", err
	}
	return filepath.Base(outPath), nil
}

func (p *openSubtitlesProvider) FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string) {
	if p.blocker.blocked(time.Now()) {
		printMu.Lock()
		fmt.Printf("[opensubtitles] %s\n  daily limit reached — skipping\n", filepath.Base(videoPath))
		printMu.Unlock()
		return false, "quota"
	}
	stem := episodeStem(videoPath)
	season, episode, hasSE := parseSeasonEpisode(stem)
	epTitle := episodeTitleFromStem(stem)
	type strategy struct {
		label, query             string
		enabled, byID, prefilter bool
	}

	movie := mediaType == "movie"
	idParam, parentID := "parent_imdb_id", imdbID
	var strategies []strategy
	if movie {
		idParam, parentID = "imdb_id", ""
		strategies = []strategy{
			{label: "imdb_id", enabled: imdbID != "", byID: true, prefilter: true},
			{label: "title", query: show, enabled: true, prefilter: true},
		}
	} else {
		strategies = []strategy{
			{label: "imdb+S+E", enabled: hasSE && imdbID != "", byID: true},
			{label: "show+ep", query: show + " " + epTitle, enabled: hasSE && epTitle != "", prefilter: true},
			{label: "show+S+E", query: show, enabled: hasSE, prefilter: true},
			{label: "imdb(specials)", enabled: !hasSE && imdbID != "", byID: true, prefilter: true},
			{label: "show(specials)", query: show, enabled: !hasSE, prefilter: true},
		}
	}

	lines := make([]string, 0, len(strategies)+2)
	var subtitles []map[string]any
	failure := "none"
	for _, strat := range strategies {
		if !strat.enabled || len(subtitles) > 0 {
			lines = append(lines, "  ["+strat.label+"] not executed")
			continue
		}
		params := map[string]string{"languages": "en"}
		if strat.byID {
			params[idParam] = imdbID
		} else {
			params["query"] = strat.query
		}
		if !movie && hasSE {
			params["season_number"] = strconv.Itoa(season)
			params["episode_number"] = strconv.Itoa(episode)
		}
		res, err := p.cl.search(params)
		if err != nil {
			failure = providerFailure(err)
			lines = append(lines, fmt.Sprintf("  [%s] search failed: %s", strat.label, failure))
			continue
		}
		raw := len(res)
		if strat.prefilter {
			res = filterByShow(res, keywords, parentID)
		}
		if mediaType == "series" {
			showRejected := raw - len(res)
			var rejected numberedRejections
			res, rejected = numberedSubtitles(res, stem, imdbID, epTitle, season, episode)
			lines = append(lines, numberedSearchReport(strat.label, raw, showRejected, len(res), rejected))
		} else {
			valid := res[:0]
			for _, row := range res {
				files, _ := attrs(row)["files"].([]any)
				if automaticFileID(files) > 0 {
					valid = append(valid, row)
				}
			}
			res = valid
			lines = append(lines, fmt.Sprintf("  [%s] %d result(s)", strat.label, len(res)))
		}
		subtitles = res
	}

	flush := func(ok bool) bool {
		printMu.Lock()
		fmt.Printf("[opensubtitles] %s\n%s\n", filepath.Base(videoPath), strings.Join(lines, "\n"))
		printMu.Unlock()
		return ok
	}

	if len(subtitles) == 0 {
		lines = append(lines, "  No subtitles found.")
		return flush(false), failure
	}

	best := subtitles[0]
	bestCount := downloadCount(best)
	for _, s := range subtitles[1:] {
		if count := downloadCount(s); count > bestCount {
			best, bestCount = s, count
		}
	}
	lines = append(lines, fmt.Sprintf("  Selected candidate (downloads: %d)", bestCount))

	fid, _ := fileID(best) // All accepted rows have a usable file ID.
	name, err := p.DownloadCandidate(strconv.Itoa(fid), videoPath)
	if err != nil {
		outcome := providerFailure(err)
		lines = append(lines, "  Download failed: "+outcome)
		return flush(false), outcome
	}
	lines = append(lines, fmt.Sprintf("  Saved: %s", name))
	return flush(true), ""
}
