package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// wyzieResult is one search row; link is a path on the test server.
type wyzieResult struct {
	release, link string
}

// runWyzieDownloads serves the given search rows in order and answers each
// download link from dl (path+query → status, body). Unlisted links 500.
func runWyzieDownloads(t *testing.T, stem string, rows []wyzieResult, dl map[string]func(w http.ResponseWriter)) (ok bool, outcome, saved string, tried []string) {
	t.Helper()
	dir := t.TempDir()
	video := filepath.Join(dir, stem+".mkv")
	if err := os.WriteFile(video, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			out := make([]map[string]any, 0, len(rows))
			for _, row := range rows {
				out = append(out, map[string]any{"release": row.release, "language": "en", "url": srv.URL + row.link})
			}
			_ = json.NewEncoder(w).Encode(out)
			return
		}
		q := r.URL.Query()
		q.Del("format")
		q.Del("encoding")
		key := r.URL.Path
		if enc := q.Encode(); enc != "" {
			key += "?" + enc
		}
		mu.Lock()
		tried = append(tried, key)
		mu.Unlock()
		if h, found := dl[key]; found {
			h(w)
			return
		}
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}
	ok, outcome = p.FetchSubtitle(video, "Show", nil, "0426769", "series", &sync.Mutex{})
	if data, err := os.ReadFile(subtitlePath(video)); err == nil {
		saved = string(data)
	} else if !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return ok, outcome, saved, tried
}

func wyzieEmpty(w http.ResponseWriter) {
	w.WriteHeader(http.StatusNotFound)
	_, _ = io.WriteString(w, `{"code":404,"message":"No subtitles found","details":"No subtitles available for this request"}`)
}

func wyzieSRT(body string) func(http.ResponseWriter) {
	return func(w http.ResponseWriter) { _, _ = io.WriteString(w, body) }
}

// Wyzie lists links whose subtitle no longer exists: the download answers 404
// "No subtitles found". That candidate is empty, so the next one gets a turn.
func TestWyzieEmptyLinkFallsThroughToNextCandidate(t *testing.T) {
	ok, outcome, saved, tried := runWyzieDownloads(t, "Show.S01E13",
		[]wyzieResult{{"Show.S01E13.1080p", "/dl?n=a"}, {"Show 1080p", "/dl?n=b"}},
		map[string]func(http.ResponseWriter){"/dl?n=a": wyzieEmpty, "/dl?n=b": wyzieSRT("sub-b")})
	if !ok || outcome != "" || saved != "sub-b" {
		t.Fatalf("got (%v, %q, %q) after %v, want (true, \"\", sub-b)", ok, outcome, saved, tried)
	}
}

// Every candidate being empty is a verdict ("none"), not a provider failure:
// the retry queue must not keep deferring the file as if wyzie were down.
func TestWyzieAllEmptyLinksIsNone(t *testing.T) {
	ok, outcome, saved, _ := runWyzieDownloads(t, "Show.S01E13",
		[]wyzieResult{{"Show.S01E13.1080p", "/dl?n=a"}},
		map[string]func(http.ResponseWriter){"/dl?n=a": wyzieEmpty})
	if ok || outcome != "none" || saved != "" {
		t.Fatalf("got (%v, %q, %q), want (false, none, no file)", ok, outcome, saved)
	}
}

// The /translate endpoint words its dead link in the singular (seen live on
// 2026-12-19): "No subtitle found" / "has no text to translate".
func TestWyzieDeadTranslationIsNone(t *testing.T) {
	dead := func(w http.ResponseWriter) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `{"code":404,"message":"No subtitle found","details":"The subtitle file for this title has no text to translate."}`)
	}
	ok, outcome, _, _ := runWyzieDownloads(t, "Show.S01E13",
		[]wyzieResult{{"", "/translate?tk=x&target=English"}},
		map[string]func(http.ResponseWriter){"/translate?target=English&tk=x": dead})
	if ok || outcome != "none" {
		t.Fatalf("got (%v, %q), want (false, none)", ok, outcome)
	}
}

// The nameless rows of one /translate source differ only in their English
// variant (target=English, English (Canada), …): one empty answer covers all.
func TestWyzieTranslationVariantsAreOneSource(t *testing.T) {
	var rows []wyzieResult
	for _, target := range []string{"English", "English%20(Canada)", "English%20(United%20Kingdom)"} {
		rows = append(rows, wyzieResult{"", "/translate?tk=same&target=" + target})
	}
	ok, outcome, _, tried := runWyzieDownloads(t, "Show.S01E13", rows,
		map[string]func(http.ResponseWriter){
			"/translate?target=English&tk=same":                      wyzieEmpty,
			"/translate?target=English+%28Canada%29&tk=same":         wyzieEmpty,
			"/translate?target=English+%28United+Kingdom%29&tk=same": wyzieEmpty,
		})
	if ok || outcome != "none" || len(tried) != 1 {
		t.Fatalf("got (%v, %q) after downloads %v, want (false, none) after one", ok, outcome, tried)
	}
}

// A throttled or failing download is transient: stop there instead of
// spending more requests, and report an error so the file is deferred.
func TestWyzieThrottledDownloadStops(t *testing.T) {
	throttled := func(w http.ResponseWriter) {
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, `{"message":"Too many requests"}`)
	}
	ok, outcome, _, tried := runWyzieDownloads(t, "Show.S01E13",
		[]wyzieResult{{"Show.S01E13.1080p", "/dl?n=a"}, {"Show 1080p", "/dl?n=b"}},
		map[string]func(http.ResponseWriter){"/dl?n=a": throttled, "/dl?n=b": wyzieSRT("sub-b")})
	if ok || outcome != "error" || len(tried) != 1 {
		t.Fatalf("got (%v, %q) after downloads %v, want (false, error) after one", ok, outcome, tried)
	}
}

// Empty sources cost one request each, so only the best few are tried.
func TestWyzieTriesAtMostThreeSources(t *testing.T) {
	var rows []wyzieResult
	dl := map[string]func(http.ResponseWriter){}
	for i := range 5 {
		link := fmt.Sprintf("/dl?n=%d", i)
		rows = append(rows, wyzieResult{"Show 1080p", link})
		dl[link] = wyzieEmpty
	}
	ok, outcome, _, tried := runWyzieDownloads(t, "Show.S01E13", rows, dl)
	if ok || outcome != "none" || len(tried) != wyzieMaxSources {
		t.Fatalf("got (%v, %q) after downloads %v, want (false, none) after %d", ok, outcome, tried, wyzieMaxSources)
	}
}

type wyzieTestTransport func(*http.Request) (*http.Response, error)

func (f wyzieTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Parallel fetch workers share the cached provider; its requests (searches
// and downloads alike) start at least one spacing apart, the burst that drew
// wyzie's 429s on 2026-12-19.
func TestWyzieSpacesRequestsAcrossWorkers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		var mu sync.Mutex
		var starts []time.Duration
		p := &wyzieProvider{
			apiKey:  "k",
			base:    "https://wyzie.test/search",
			spacing: time.Second,
			hc: &http.Client{Transport: wyzieTestTransport(func(r *http.Request) (*http.Response, error) {
				mu.Lock()
				starts = append(starts, time.Since(start))
				mu.Unlock()
				body := `[{"release":"Show.S01E13.1080p","url":"https://wyzie.test/dl"}]`
				if r.URL.Path == "/dl" {
					body = "sub"
				}
				return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
			})},
		}
		dir := t.TempDir()
		var wg sync.WaitGroup
		for _, stem := range []string{"Show.S01E13", "Show.S01E13.copy"} {
			video := filepath.Join(dir, stem+".mkv")
			wg.Go(func() { p.FetchSubtitle(video, "Show", nil, "1", "series", &sync.Mutex{}) })
		}
		wg.Wait()
		if len(starts) != 4 {
			t.Fatalf("request starts = %v, want 4 (two searches, two downloads)", starts)
		}
		for i := 1; i < len(starts); i++ {
			if gap := starts[i] - starts[i-1]; gap < time.Second {
				t.Fatalf("request starts = %v: gap %v under the 1s spacing", starts, gap)
			}
		}
	})
}
