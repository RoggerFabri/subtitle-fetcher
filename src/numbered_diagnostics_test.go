package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

type numberedTestTransport func(*http.Request) (int, string)

func (f numberedTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	status, body := f(req)
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
}

func numberedTestProvider(f numberedTestTransport) *openSubtitlesProvider {
	p := &openSubtitlesProvider{}
	p.cl = &client{base: "http://provider.invalid", hc: &http.Client{Transport: f}, token: "token"}
	p.cl.blocker = &p.blocker
	return p
}

// Fetch workers search in parallel but share one API limit of 5 a second.
func TestOpenSubtitlesSearchesSharePacing(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		begin := time.Now()
		var starts []time.Duration
		p := numberedTestProvider(func(*http.Request) (int, string) {
			starts = append(starts, time.Since(begin))
			if len(starts) == 3 {
				return http.StatusTooManyRequests, `{}`
			}
			return http.StatusOK, `{"data":[]}`
		})
		var wg sync.WaitGroup
		for range 4 {
			wg.Go(func() {
				if _, err := p.cl.search(map[string]string{"query": "Show"}); err != nil {
					t.Error(err)
				}
			})
		}
		wg.Wait()
		// The third is throttled and retried alone before the fourth starts.
		retry := 2*osSearchSpacing + osRetryDelay
		want := []time.Duration{0, osSearchSpacing, 2 * osSearchSpacing, retry, retry}
		if !slices.Equal(starts, want) {
			t.Fatalf("search starts = %v, want %v", starts, want)
		}
	})
}

func captureNumberedSearchLog(t *testing.T, run func()) string {
	t.Helper()
	// A temp file, not a pipe: writes under a synctest bubble block on the
	// netpoller, which never runs inside the bubble, so a full pipe would
	// deadlock. File writes never block.
	f, err := os.CreateTemp(t.TempDir(), "sflog-")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	previous := os.Stdout
	os.Stdout = f
	defer func() { os.Stdout = previous }()
	run()
	if err := f.Sync(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(f.Name())
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestNumberedSearchDistinguishesEmptyRejectedAndNotExecuted(t *testing.T) {
	const rejected = `{"data":[
		{"attributes":{"release":"Other Series S01E11","feature_details":{"title":"Hiccups"},"files":[{"file_id":1}]}},
		{"attributes":{"release":"Peppa.Pig.S01E12","files":[{"file_id":2}]}},
		{"attributes":{"release":"Peppa.Pig.S01E11","feature_details":{"parent_imdb_id":12},"files":[{"file_id":3}]}},
		{"attributes":{"release":"Peppa.Pig.S01E11","feature_details":{"season_number":2},"files":[{"file_id":4}]}},
		{"attributes":{"release":"Peppa.Pig.S01E11","feature_details":{"episode_number":12},"files":[{"file_id":5}]}},
		{"attributes":{"release":"Peppa.Pig.S01E11","feature_details":{"parent_title":"Peppa Pig","title":"\"Peppa Pig\" Dressing Up"},"files":[{"file_id":6}]}},
		{"attributes":{"release":"Peppa.Pig.S01E11","files":[{"file_id":7},{"file_id":8}]}},
		{"attributes":{"release":"Peppa.Pig.S01E11","files":[{}]}}
	]}`
	p := numberedTestProvider(func(r *http.Request) (int, string) {
		if r.URL.Path != "/subtitles" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			return http.StatusBadRequest, ""
		}
		if r.URL.Query().Get("query") == "Peppa Pig Hiccups" {
			return http.StatusOK, rejected
		}
		return http.StatusOK, `{"data":[]}`
	})
	video := filepath.Join(t.TempDir(), "Peppa.Pig.S01E11.Hiccups.1080p.WEBRip.mkv")
	log := captureNumberedSearchLog(t, func() {
		synctest.Test(t, func(t *testing.T) {
			if ok, outcome := p.FetchSubtitle(video, "Peppa Pig", []string{"peppa"}, "0426769", "series", &sync.Mutex{}); ok || outcome != "none" {
				t.Fatalf("rejected episodes: ok=%v outcome=%q", ok, outcome)
			}
		})
	})
	for strategy, want := range map[string][]string{
		"imdb+S+E":       {"raw=0", "show-rejected=0", "accepted=0"},
		"show+ep":        {"raw=8", "show-rejected=1", "accepted=0", "release=1", "parent=1", "season=1", "episode=1", "title=1", "file-count=1", "file-id=1"},
		"imdb(specials)": {"not executed"},
	} {
		_, report, ok := strings.Cut(log, "["+strategy+"] ")
		line, _, _ := strings.Cut(report, "\n")
		for _, field := range want {
			if !ok || !strings.Contains(line, field) {
				t.Errorf("strategy %q: missing %q in %q", strategy, field, line)
			}
		}
	}
}

func TestNumberedSearchInvalidWinnerDoesNotMaskRunnerUp(t *testing.T) {
	const invalid = `{"attributes":{"release":"Peppa.Pig.S02E03","download_count":100,"files":[%s]}}`
	const valid = `{"attributes":{"release":"Peppa.Pig.S02E03.private-provider-release","feature_details":{"parent_imdb_id":426769,"season_number":2,"episode_number":3,"parent_title":"Peppa Pig","title":"\"Peppa Pig\" Polly's Holiday"},"files":[{"file_id":43}]}}`
	broken := []string{`{}`, `{"file_id":"99"}`, `{"file_id":-4}`, `{"file_id":0}`, `{"file_id":99.5}`, `{"file_id":9223372036854775808}`}
	for i, file := range broken {
		broken[i] = fmt.Sprintf(invalid, file)
	}
	p := numberedTestProvider(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/subtitles":
			if r.URL.Query().Get("parent_imdb_id") != "" {
				return http.StatusOK, `{"data":[` + broken[0] + `]}`
			}
			return http.StatusOK, `{"data":[` + strings.Join(broken, ",") + `,` + valid + `]}`
		case "/download":
			var request struct {
				FileID int `json:"file_id"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.FileID != 43 {
				t.Errorf("requested invalid or lower-ranked file: %d (%v)", request.FileID, err)
				return http.StatusBadRequest, ""
			}
			return http.StatusOK, `{"link":"http://127.0.0.1:0/subtitle.srt"}`
		case "/subtitle.srt":
			return http.StatusOK, "Polly's Holiday"
		default:
			t.Errorf("unexpected API request: %s %s", r.Method, r.URL.Path)
			return http.StatusBadRequest, ""
		}
	})
	video := filepath.Join(t.TempDir(), "Peppa.Pig.S02E03.Polly's.Holiday.1080p.WEBRip.mkv")
	log := captureNumberedSearchLog(t, func() {
		synctest.Test(t, func(t *testing.T) {
			if ok, outcome := p.FetchSubtitle(video, "Peppa Pig", []string{"peppa"}, "0426769", "series", &sync.Mutex{}); !ok || outcome != "" {
				t.Fatalf("valid runner-up: ok=%v outcome=%q", ok, outcome)
			}
		})
	})
	if !strings.Contains(log, "[show+S+E] not executed") || strings.Contains(log, "private-provider-release") {
		t.Error("later strategy or selected release was not reported safely")
	}
	if data, err := os.ReadFile(subtitlePath(video)); err != nil || string(data) != "Polly's Holiday" {
		t.Fatalf("subtitle sidecar: %q, %v", data, err)
	}
}

func TestNumberedSearchRefusesMismatchedHouseRulesAndBundles(t *testing.T) {
	for _, tc := range []struct{ stem, rows string }{
		{"Peppa.Pig.S08E52.House.Rules.1080p", `{"data":[{"attributes":{"release":"Peppa.Pig.S08E50","feature_details":{"parent_imdb_id":426769,"season_number":8,"episode_number":50,"title":"House Rules"},"files":[{"file_id":50}]}}]}`},
		{"Peppa.Pig.S01E11E12.1080p", `{"data":[
			{"attributes":{"release":"Peppa.Pig.S01E11","files":[{"file_id":11}]}},
			{"attributes":{"release":"Peppa.Pig.S01E11E12","files":[{"file_id":11},{"file_id":12}]}}
		]}`},
	} {
		t.Run(tc.stem, func(t *testing.T) {
			const privateBody = "private provider body with credential"
			p := numberedTestProvider(func(r *http.Request) (int, string) {
				if r.URL.Path != "/subtitles" {
					t.Errorf("unexpected download: %s %s", r.Method, r.URL.Path)
					return http.StatusBadRequest, ""
				}
				if r.URL.Query().Get("query") == "Peppa Pig" {
					return http.StatusBadRequest, privateBody
				}
				return http.StatusOK, tc.rows
			})
			video := filepath.Join(t.TempDir(), tc.stem+".mkv")
			log := captureNumberedSearchLog(t, func() {
				synctest.Test(t, func(t *testing.T) {
					if ok, outcome := p.FetchSubtitle(video, "Peppa Pig", []string{"peppa"}, "0426769", "series", &sync.Mutex{}); ok || outcome != "error" {
						t.Fatalf("unusable rows and failed last strategy: ok=%v outcome=%q", ok, outcome)
					}
				})
			})
			if strings.Contains(log, privateBody) || !strings.Contains(log, "[show+S+E] search failed: error") {
				t.Errorf("search error not reported safely")
			}
			if _, err := os.Stat(subtitlePath(video)); !os.IsNotExist(err) {
				t.Fatalf("unexpected subtitle sidecar: %v", err)
			}
		})
	}
}
