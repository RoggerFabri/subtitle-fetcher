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
				result := map[string]any{"release": row.release, "language": "en", "url": srv.URL + row.link}
				if strings.HasPrefix(row.link, "/translate") { // wyzie's AI translations
					result["machine"], result["ai"], result["source"] = true, true, "ai"
				}
				out = append(out, result)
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

// Wyzie lists AI translations (machine: true, served from /translate) beside
// real subtitles. They are never used, even when they would download fine.
func TestWyzieSkipsMachineTranslations(t *testing.T) {
	translated := wyzieSRT("machine-translated")
	ok, outcome, saved, tried := runWyzieDownloads(t, "Show.S01E13",
		[]wyzieResult{{"", "/translate?tk=x&target=English"}, {"", "/translate?tk=x&target=English%20(Canada)"}},
		map[string]func(http.ResponseWriter){
			"/translate?target=English&tk=x":              translated,
			"/translate?target=English+%28Canada%29&tk=x": translated,
		})
	if ok || outcome != "none" || saved != "" || len(tried) != 0 {
		t.Fatalf("only translations: got (%v, %q, %q) after downloads %v, want (false, none, no file) without downloads", ok, outcome, saved, tried)
	}

	ok, _, saved, tried = runWyzieDownloads(t, "Show.S01E13",
		[]wyzieResult{{"", "/translate?tk=x&target=English"}, {"Show 1080p", "/dl?n=real"}},
		map[string]func(http.ResponseWriter){"/translate?target=English&tk=x": translated, "/dl?n=real": wyzieSRT("real")})
	if !ok || saved != "real" || len(tried) != 1 {
		t.Fatalf("translation then real: got (%v, %q) after downloads %v, want the real subtitle only", ok, saved, tried)
	}
}

// The picker never offers AI translations either.
func TestWyziePickerOmitsMachineTranslations(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `[{"release":null,"language":"en","url":"https://sub.wyzie.io/translate?tk=x","machine":true,"ai":true,"source":"ai"},`+
			`{"release":"Show.S01E13.1080p","language":"en","url":"https://sub.wyzie.io/c/real"}]`)
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}
	got, err := p.SearchSubtitles("Show.S01E13.mkv", "Show", nil, "1", "series")
	if err != nil || len(got) != 1 || got[0].Name != "Show.S01E13.1080p" {
		t.Fatalf("picker candidates = %+v (err %v), want only Show.S01E13.1080p", got, err)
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
