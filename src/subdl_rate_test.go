package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

const subdlTestEmpty = `{"status":true,"subtitles":[]}`

type subdlTestTransport func(*http.Request) (*http.Response, error)

func (f subdlTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func subdlTestProvider(handler func(*http.Request) (*http.Response, error)) *subdlProvider {
	return &subdlProvider{
		apiKey: "test-key",
		base:   "https://subdl.test/api",
		hc:     &http.Client{Transport: subdlTestTransport(handler)},
	}
}

func subdlTestResponse(status int, content string) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(content))}
}

type subdlHeldBody struct {
	io.ReadCloser
	unblock <-chan struct{}
}

func (b subdlHeldBody) Read(buf []byte) (int, error) {
	<-b.unblock
	return b.ReadCloser.Read(buf)
}

// SubDL answers "can't find movie or tv" when it doesn't know the title. That
// is an empty result: the name variants still run, and the outcome is "none"
// so the retry queue counts an attempt instead of deferring forever.
func TestSubdlUnknownTitleIsEmpty(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var queries []string
		p := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
			q := r.URL.Query()
			queries = append(queries, q.Get("imdb_id")+"|"+q.Get("film_name"))
			return subdlTestResponse(http.StatusOK, `{"status":false,"error":"can't find movie or tv"}`), nil
		})
		ok, outcome := p.FetchSubtitle("/media/Peppa Pig/Peppa.Pig.S05E29.Sailing.Boat.mkv", "Peppa Pig", nil, "0426769", "series", &sync.Mutex{})
		want := []string{"tt0426769|", "|Peppa Pig Sailing Boat", "|Peppa Pig"}
		if ok || outcome != "none" || !reflect.DeepEqual(queries, want) {
			t.Fatalf("got (%v, %q) after queries %q, want (false, none) after %q", ok, outcome, queries, want)
		}
	})
}

// A 200 with status:false carries the reason in the body's error field;
// the log line must keep it instead of a generic message (observed in the
// 2026-12-14 diagnostic batch).
func TestSubdlStatusFalseKeepsErrorCode(t *testing.T) {
	p := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
		return subdlTestResponse(http.StatusOK, `{"status":false,"error":"no_episodes"}`), nil
	})
	_, err := p.searchContext(context.Background(), map[string]string{"api_key": "k"})
	if err == nil || !strings.Contains(err.Error(), "no_episodes") {
		t.Fatalf("status:false lost its error code: %v", err)
	}
	p2 := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
		return subdlTestResponse(http.StatusOK, `{"status":false}`), nil
	})
	_, err = p2.searchContext(context.Background(), map[string]string{"api_key": "k"})
	if err == nil || !strings.Contains(err.Error(), "unspecified") {
		t.Fatalf("status:false without a code: %v", err)
	}
}

func TestSubdlPacesAutomaticAndPickerThroughBody(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		unblock := make(chan struct{})
		var starts []time.Duration
		p := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
			starts = append(starts, time.Since(start))
			resp := subdlTestResponse(http.StatusOK, subdlTestEmpty)
			if len(starts) == 1 {
				resp.Body = subdlHeldBody{ReadCloser: resp.Body, unblock: unblock}
			}
			return resp, nil
		})

		picker := make(chan error, 1)
		go func() {
			_, err := p.SearchSubtitles("Film.mkv", "Film", nil, "123", "movie")
			picker <- err
		}()
		synctest.Wait()

		automatic := make(chan string, 1)
		go func() {
			_, outcome := p.FetchSubtitle("Film.mkv", "Film", nil, "", "movie", &sync.Mutex{})
			automatic <- outcome
		}()
		time.Sleep(2 * time.Second)
		synctest.Wait()
		if len(starts) != 1 {
			t.Errorf("HTTP starts while first body is open = %v, want one", starts)
		}
		close(unblock)
		if err := <-picker; err != nil {
			t.Fatal(err)
		}
		if got := <-automatic; got != "none" {
			t.Fatalf("automatic outcome = %q, want none", got)
		}
		if want := []time.Duration{0, 2 * time.Second, 3 * time.Second}; !reflect.DeepEqual(starts, want) {
			t.Fatalf("request starts = %v, want %v", starts, want)
		}
	})
}

func TestSubdlBurstStopsVariantsUntilReopened(t *testing.T) {
	for _, tc := range []struct {
		name       string
		retryAfter func(time.Time) string
		wantWait   time.Duration
	}{
		{"fallback", func(time.Time) string { return "" }, 3 * time.Second},
		{"seconds", func(time.Time) string { return "7" }, 7 * time.Second},
		{"date", func(now time.Time) string { return now.Add(5 * time.Second).UTC().Format(http.TimeFormat) }, 5 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				start := time.Now()
				var queries []string
				p := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
					q := r.URL.Query()
					queries = append(queries, q.Get("imdb_id")+q.Get("film_name"))
					if len(queries) == 1 {
						resp := subdlTestResponse(http.StatusTooManyRequests, `{"status":false,"error":"too_many_requests","message":"slow down"}`)
						resp.Header.Set("Retry-After", tc.retryAfter(start))
						return resp, nil
					}
					return subdlTestResponse(http.StatusOK, subdlTestEmpty), nil
				})
				fetch := func() (bool, string) {
					return p.FetchSubtitle("Film.mkv", "Film", nil, "123", "movie", &sync.Mutex{})
				}

				if ok, outcome := fetch(); ok || outcome != "error" || time.Since(start) != 0 {
					t.Fatalf("burst fetch = (%v, %q) after %s, want immediate error", ok, outcome, time.Since(start))
				}
				if until, active := p.transientDeadlineAt(start); !active || !until.Equal(start.Add(tc.wantWait)) {
					t.Fatalf("transient deadline = %s, active=%v; want %s", until, active, start.Add(tc.wantWait))
				}
				time.Sleep(tc.wantWait - time.Nanosecond)
				if _, err := p.SearchSubtitles("Film.mkv", "Film", nil, "123", "movie"); !errors.Is(err, errProviderCooling) {
					t.Fatalf("picker during cooldown = %v, want transient error", err)
				}
				if len(queries) != 1 {
					t.Fatalf("queries before cooldown expires = %v, want IMDb only", queries)
				}

				time.Sleep(time.Nanosecond)
				if ok, outcome := fetch(); ok || outcome != "none" {
					t.Fatalf("empty results after reopening = (%v, %q), want miss", ok, outcome)
				}
				if want := []string{"tt123", "tt123", "Film"}; !reflect.DeepEqual(queries, want) {
					t.Fatalf("queries = %v, want %v", queries, want)
				}
			})
		})
	}
}

func TestSubdlDailyLimitAfterCooldown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		hits := 0
		p := subdlTestProvider(func(*http.Request) (*http.Response, error) {
			hits++
			if hits == 1 {
				return subdlTestResponse(http.StatusTooManyRequests, `{"status":false,"error":"too_many_requests","message":"slow down"}`), nil
			}
			return subdlTestResponse(http.StatusTooManyRequests, `{"status":false,"statusCode":429,"error":"daily_limit","message":"Daily Limit"}`), nil
		})
		search := func() error {
			_, err := p.SearchSubtitles("Show.S01E02.Title.mkv", "Show", nil, "123", "series")
			return err
		}
		if err := search(); !errors.Is(err, errProviderCooling) || hits != 1 {
			t.Fatalf("first picker search = %v (%d requests), want transient and one request", err, hits)
		}
		time.Sleep(3 * time.Second)
		if err := search(); !errors.Is(err, errDailyLimit) || hits != 2 {
			t.Fatalf("picker search after reopening = %v (%d requests), want daily limit and two requests total", err, hits)
		}
		if _, active := p.transientDeadlineAt(time.Now()); active {
			t.Fatal("an API daily limit must not set a transient cooldown")
		}
		if until, active := p.quotaDeadlineAt(time.Now()); !active || !until.Equal(nextUTCMidnight(start)) {
			t.Fatalf("daily reset = %s, active=%v; want next UTC midnight", until, active)
		}
		if ok, outcome := p.FetchSubtitle("Show.S01E02.Title.mkv", "Show", nil, "123", "series", &sync.Mutex{}); ok || outcome != "quota" || hits != 2 {
			t.Fatalf("blocked automatic fetch = (%v, %q) (%d requests), want quota without network", ok, outcome, hits)
		}
	})
}

func TestSubdlSearchFailureIsNotMiss(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		for _, picker := range []bool{false, true} {
			hits := 0
			p := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
				hits++
				if r.URL.Query().Get("imdb_id") != "" {
					return subdlTestResponse(http.StatusInternalServerError, `{"error":"private upstream diagnostic"}`), nil
				}
				return subdlTestResponse(http.StatusOK, subdlTestEmpty), nil
			})
			if picker {
				if _, err := p.SearchSubtitles("Show.S01E02.Title.mkv", "Show", nil, "123", "series"); err == nil || strings.Contains(err.Error(), "private") {
					t.Fatalf("picker upstream failure = %v, want sanitized error", err)
				}
			} else if ok, outcome := p.FetchSubtitle("Show.S01E02.Title.mkv", "Show", nil, "123", "series", &sync.Mutex{}); ok || outcome != "error" {
				t.Fatalf("automatic upstream failure = (%v, %q), want error", ok, outcome)
			}
			if hits != 1 {
				t.Fatalf("picker=%v: %d requests after upstream failure, want one", picker, hits)
			}
		}
	})
}

func TestSubdlCanceledWhileWaitingForPacing(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		hits := 0
		p := subdlTestProvider(func(*http.Request) (*http.Response, error) {
			hits++
			return subdlTestResponse(http.StatusOK, subdlTestEmpty), nil
		})
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		p.ctx = ctx

		done := make(chan error, 1)
		go func() {
			_, err := p.SearchSubtitles("Film.mkv", "Film", nil, "123", "movie")
			done <- err
		}()
		synctest.Wait()
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) || hits != 1 {
			t.Fatalf("canceled picker search = %v (%d requests), want canceled after IMDb miss", err, hits)
		}
	})
}

// The live download host allows 50 files a day on a free key. Searches have
// their own allowance, so they go on and files without a match are settled.
func TestSubdlDownloadLimitKeepsSearching(t *testing.T) {
	video := filepath.Join(t.TempDir(), "Show.S01E02.mkv")
	synctest.Test(t, func(t *testing.T) {
		reset := time.Now().Add(9 * time.Hour)
		api, zip, results := 0, 0, `{"status":true,"subtitles":[{"release_name":"Show.S01E02","url":"/subtitle/show.zip"}]}`
		p := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
			if r.URL.Path == "/api" {
				api++
				return subdlTestResponse(http.StatusOK, results), nil
			}
			zip++
			resp := subdlTestResponse(http.StatusTooManyRequests, `{"error":"api_download_limit_exceeded","message":"Free daily download limit reached (50/day).","limit":50}`)
			resp.Header.Set("Retry-After", "32400")
			return resp, nil
		})
		fetch := func() string {
			_, outcome := p.FetchSubtitle(video, "Show", nil, "123", "series", &sync.Mutex{})
			return outcome
		}
		for range 2 {
			if got := fetch(); got != "quota" {
				t.Fatalf("match over the download limit = %q, want quota", got)
			}
		}
		if api != 2 || zip != 1 {
			t.Fatalf("%d searches and %d downloads, want 2 and 1", api, zip)
		}
		if until, active := p.quotaDeadlineAt(time.Now()); !active || !until.Equal(reset) {
			t.Fatalf("quota deadline = %s, active=%v; want %s", until, active, reset)
		}
		if _, active := p.transientDeadlineAt(time.Now()); active {
			t.Fatal("the daily download limit was also reported as a transient cooldown")
		}
		results = subdlTestEmpty
		if got := fetch(); got != "none" {
			t.Fatalf("no match over the download limit = %q, want none", got)
		}
	})
}

func TestSubdlZipRateLimitIsTransient(t *testing.T) {
	video := filepath.Join(t.TempDir(), "Film.mkv")
	archive := srtZip(t, [2]string{"Film.srt", "subtitle"})
	synctest.Test(t, func(t *testing.T) {
		api, zip := 0, 0
		p := subdlTestProvider(func(r *http.Request) (*http.Response, error) {
			switch r.URL.Path {
			case "/api":
				api++
				return subdlTestResponse(http.StatusOK, `{"status":true,"subtitles":[{"release_name":"Film","url":"/subtitle/film.zip","language":"EN"}]}`), nil
			case "/subtitle/film.zip":
				zip++
				if zip == 1 {
					resp := subdlTestResponse(http.StatusTooManyRequests, `{"error":"daily_limit"}`)
					resp.Header.Set("Retry-After", "4")
					return resp, nil
				}
				return subdlTestResponse(http.StatusOK, string(archive)), nil
			default:
				return nil, fmt.Errorf("unexpected test request path: %s", r.URL.Path)
			}
		})

		if ok, outcome := p.FetchSubtitle(video, "Film", nil, "123", "movie", &sync.Mutex{}); ok || outcome != "error" {
			t.Fatalf("automatic ZIP 429 = (%v, %q), want transient error", ok, outcome)
		}
		if _, active := p.quotaDeadlineAt(time.Now()); active {
			t.Fatal("a ZIP response must not set the API's daily blocker")
		}
		if _, err := p.DownloadCandidate("/subtitle/film.zip", video); !errors.Is(err, errProviderCooling) {
			t.Fatalf("picker ZIP during cooldown = %v, want transient error", err)
		}
		if api != 1 || zip != 1 {
			t.Fatalf("before reopening: %d API requests, %d downloads, want one each", api, zip)
		}
		if found, err := p.SearchSubtitles(video, "Film", nil, "123", "movie"); err != nil || len(found) != 1 {
			t.Fatalf("picker search during ZIP cooldown = (%v, %v), want its result", found, err)
		}

		time.Sleep(4 * time.Second)
		if name, err := p.DownloadCandidate("/subtitle/film.zip", video); err != nil || name != "Film.srt" || zip != 2 {
			t.Fatalf("picker ZIP after reopening = (%q, %v) (%d downloads)", name, err, zip)
		}
		data, err := os.ReadFile(filepath.Join(filepath.Dir(video), "Film.srt"))
		if err != nil || string(data) != "subtitle" {
			t.Fatalf("subtitle after reopening: %q, %v", data, err)
		}
	})
}
