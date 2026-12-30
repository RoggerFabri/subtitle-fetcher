package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
	"time"
)

// Focused signal tests for the daily-quota cooldown: quotaDeadline reports
// the provider's own reset when one is active and next UTC midnight otherwise;
// providers honour reset_at (future only), treat wyzie's explicit empty-result
// 400/404 separately from a generic 404, catch the daily limit on the response
// after a burst retry, and make zero HTTP calls while blocked. All servers are
// httptest — no live requests, no real sleeps (retry delays are overridden).

func TestQuotaDeadline(t *testing.T) {
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)

	reset := now.Add(90 * time.Minute)
	w := &wyzieProvider{}
	w.blocker.set(reset)
	if got := quotaDeadline(w, now); !got.Equal(reset) {
		t.Fatalf("wyzie quotaDeadline = %s, want its own reset %s", got, reset)
	}

	s := &subdlProvider{}
	s.blocker.set(now.Add(-time.Hour)) // expired — must not count as active
	if got := quotaDeadline(s, now); !got.Equal(nextUTCMidnight(now)) {
		t.Fatalf("expired subdl blocker quotaDeadline = %s, want next midnight %s", got, nextUTCMidnight(now))
	}

	o := &openSubtitlesProvider{}
	o.blocker.set(now.Add(time.Hour))
	if got := quotaDeadline(o, now); !got.Equal(now.Add(time.Hour)) {
		t.Fatalf("opensubtitles quotaDeadline = %s, want its own reset", got)
	}

	if got := quotaDeadline(&fakeProvider{name: "x"}, now); !got.Equal(nextUTCMidnight(now)) {
		t.Fatalf("provider without a blocker quotaDeadline = %s, want next midnight", got)
	}
}

func TestResetDeadlineIgnoresStaleResetAt(t *testing.T) {
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)

	future := now.Add(time.Hour).Unix()
	if got := resetDeadline([]byte(`{"reset_at":`+strconv.FormatInt(future, 10)+`}`), now); !got.Equal(time.Unix(future, 0).UTC()) {
		t.Fatalf("resetDeadline = %s, want future reset_at %s", got, time.Unix(future, 0))
	}
	past := now.Add(-time.Hour).Unix()
	if got := resetDeadline([]byte(`{"reset_at":`+strconv.FormatInt(past, 10)+`}`), now); !got.Equal(nextUTCMidnight(now)) {
		t.Fatalf("stale reset_at quotaDeadline = %s, want next midnight", got)
	}
	if got := resetDeadline([]byte(`{"error":"daily"}`), now); !got.Equal(nextUTCMidnight(now)) {
		t.Fatalf("missing reset_at quotaDeadline = %s, want next midnight", got)
	}
}

// --- wyzie: explicit empty result vs generic 404 ---

func wyzieAt(t *testing.T, status int, body string) (*wyzieProvider, *int) {
	t.Helper()
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return &wyzieProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}, &hits
}

func TestWyzieExplicitEmptyResultIsNone(t *testing.T) {
	for _, tc := range []struct{ status int }{{400}, {404}} {
		p, hits := wyzieAt(t, tc.status, `{"message":"No subtitles found"}`)
		res, err := p.search("0426769", 4, 28, true)
		if err != nil || res != nil {
			t.Fatalf("%d explicit empty: (%v, %v), want (nil, nil)", tc.status, res, err)
		}
		if *hits != 1 {
			t.Fatalf("%d explicit empty made %d calls, want 1", tc.status, *hits)
		}
	}
}

func TestWyzieGeneric404IsError(t *testing.T) {
	p, _ := wyzieAt(t, 404, `{"message":"not found"}`)
	res, err := p.search("0426769", 4, 28, true)
	if err == nil || res != nil {
		t.Fatalf("generic 404: (%v, %v), want an error", res, err)
	}
	if errors.Is(err, errDailyLimit) {
		t.Errorf("generic 404 must not look like a quota outcome")
	}
}

// --- daily limit on the response after a burst retry ---

func TestWyzieDailyLimitAfterBurstRetry(t *testing.T) {
	old := wyzieBurstRetryDelay
	wyzieBurstRetryDelay = 0
	t.Cleanup(func() { wyzieBurstRetryDelay = old })

	hits := 0
	resetAt := time.Now().Add(2 * time.Hour).Unix()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if hits == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"code":429,"message":"slow down"}`)) // burst
			return
		}
		w.WriteHeader(http.StatusTooManyRequests)
		//nolint:gosec // test fixture
		_, _ = fmt.Fprintf(w, `{"code":429,"message":"Daily request limit reached","reset_at":%d}`, resetAt)
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}

	res, err := p.search("0426769", 4, 28, true)
	if !errors.Is(err, errDailyLimit) || res != nil {
		t.Fatalf("post-burst daily limit: (%v, %v), want errDailyLimit", res, err)
	}
	if hits != 2 {
		t.Fatalf("made %d calls, want 2 (burst then daily)", hits)
	}
	until, blocked := p.blocker.deadline()
	if !blocked || !until.Equal(time.Unix(resetAt, 0).UTC()) {
		t.Fatalf("blocker after post-burst daily: until=%s blocked=%v, want reset_at", until, blocked)
	}
}

// --- opensubtitles: download quota sets a cached blocker; blocked = no HTTP ---

func osProviderAt(t *testing.T, handler http.HandlerFunc) (*openSubtitlesProvider, *int) {
	t.Helper()
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	p := &openSubtitlesProvider{}
	p.cl = &client{hc: srv.Client(), base: srv.URL, apiKey: "k", username: "u", password: "p", token: "t"}
	p.cl.blocker = &p.blocker
	return p, &hits
}

func TestOpenSubtitlesDownloadQuotaBlocks(t *testing.T) {
	resetAt := time.Now().Add(3 * time.Hour).Unix()
	p, hits := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotAcceptable)
		//nolint:gosec // test fixture
		_, _ = fmt.Fprintf(w, `{"type":"daily_limit","reset_at":%d}`, resetAt)
	})

	_, err := p.DownloadCandidate("123", "/media/x.mkv")
	if !errors.Is(err, errDailyLimit) {
		t.Fatalf("406 download: err = %v, want errDailyLimit", err)
	}
	until, blocked := p.blocker.deadline()
	if !blocked || !until.Equal(time.Unix(resetAt, 0).UTC()) {
		t.Fatalf("blocker after 406: until=%s blocked=%v, want reset_at", until, blocked)
	}

	calls := *hits
	// While blocked: no further HTTP for download, search or fetch.
	if _, err := p.DownloadCandidate("123", "/media/x.mkv"); !errors.Is(err, errDailyLimit) {
		t.Fatalf("blocked DownloadCandidate err = %v, want errDailyLimit", err)
	}
	if _, err := p.SearchSubtitles("/media/x.mkv", "x", nil, "1", "movie"); !errors.Is(err, errDailyLimit) {
		t.Fatalf("blocked SearchSubtitles err = %v, want errDailyLimit", err)
	}
	var mu sync.Mutex
	ok, outcome := p.FetchSubtitle("/media/x.mkv", "x", nil, "1", "movie", &mu)
	if ok || outcome != "quota" {
		t.Fatalf("blocked FetchSubtitle = (%v, %q), want (false, \"quota\")", ok, outcome)
	}
	if *hits != calls {
		t.Fatalf("blocked calls made %d more HTTP requests, want 0", *hits-calls)
	}
}

func TestOpenSubtitlesBlockedFetchMakesNoCalls(t *testing.T) {
	p, hits := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"data":[]}`))
	})
	p.blocker.set(time.Now().Add(time.Hour))

	var mu sync.Mutex
	ok, outcome := p.FetchSubtitle("/media/x.mkv", "x", nil, "1", "movie", &mu)
	if ok || outcome != "quota" {
		t.Fatalf("blocked FetchSubtitle = (%v, %q), want (false, \"quota\")", ok, outcome)
	}
	if *hits != 0 {
		t.Fatalf("blocked fetch made %d HTTP calls, want 0", *hits)
	}
}

// The live API answers a download request without an Accept header with its
// HTML 503 page, while search and login work without one.
func TestOpenSubtitlesDownloadAcceptsJSON(t *testing.T) {
	var link string
	p, _ := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/file":
			_, _ = w.Write([]byte("subtitle"))
		case r.Header.Get("Accept") != "application/json":
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			_, _ = fmt.Fprintf(w, `{"link":%q}`, link)
		}
	})
	link = p.cl.base + "/file"

	name, err := p.DownloadCandidate("1", filepath.Join(t.TempDir(), "x.mkv"))
	if err != nil || name != "x.srt" {
		t.Fatalf("download = (%q, %v), want x.srt", name, err)
	}
}

func TestOpenSubtitlesDownloadsLeft(t *testing.T) {
	now := time.Now()
	reset := now.Add(time.Hour).UTC()
	body := fmt.Sprintf(`{"requests":66,"remaining":34,"reset_time_utc":%q`, reset.Format(time.RFC3339Nano))
	var link string
	p, _ := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/file" {
			_, _ = w.Write([]byte("subtitle"))
			return
		}
		_, _ = fmt.Fprintf(w, `%s,"link":%q}`, body, link)
	})
	link = p.cl.base + "/file"
	s := newTestServer(t)
	s.osProvider = p
	check := func(step string, at time.Time, want int, wantKnown bool) {
		t.Helper()
		if left, known := p.downloadsLeft(at); left != want || known != wantKnown {
			t.Errorf("%s: downloadsLeft = (%d, %v), want (%d, %v)", step, left, known, want, wantKnown)
		}
	}
	download := func() {
		t.Helper()
		if _, err := p.DownloadCandidate("1", filepath.Join(t.TempDir(), "x.mkv")); err != nil {
			t.Fatal(err)
		}
	}

	if _, present := s.openSubtitlesStatus(&userInfo{})["remaining_downloads"]; present {
		t.Error("the connection test reported a number before any download")
	}
	check("before any download", now, 0, false)
	download()
	check("after a download", now, 34, true)
	if got := s.openSubtitlesStatus(&userInfo{})["remaining_downloads"]; got != 34 {
		t.Errorf("connection test reports %v, want 34", got)
	}
	check("after the reset", reset, 100, true)

	body = `{"message":"ok"` // no counters: keep the last known ones
	download()
	check("reply without counters", now, 34, true)

	body = `{"requests":67,"remaining":33,"reset_time_utc":""`
	download()
	check("unreadable reset time", now, 33, true)
	check("unreadable reset time, next day", nextUTCMidnight(time.Now()), 100, true)

	p.blocker.set(reset)
	check("daily limit reached", now, 0, true)
}

// One unusable file must not look like an exhausted quota, which would skip
// the provider for every other video until midnight.
func TestOpenSubtitlesInvalidFileIsNotQuota(t *testing.T) {
	p, _ := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotAcceptable)
		_, _ = w.Write([]byte(`{"message":"Invalid file_id"}`))
	})
	if _, err := p.DownloadCandidate("1", "/media/x.mkv"); err == nil || errors.Is(err, errDailyLimit) {
		t.Fatalf("invalid file: err = %v, want a plain failure", err)
	}
	if until, blocked := p.blocker.deadline(); blocked {
		t.Fatalf("invalid file blocked the provider until %s", until)
	}
}

func TestOpenSubtitlesGeneric406IsNotBlockedForever(t *testing.T) {
	// A 406 without any reset marker still blocks (quota semantics) but until
	// the next UTC midnight, never with a past deadline.
	p, _ := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotAcceptable)
		_, _ = w.Write([]byte(`{"type":"error"}`))
	})
	if _, err := p.DownloadCandidate("1", "/media/x.mkv"); !errors.Is(err, errDailyLimit) {
		t.Fatalf("406 err = %v, want errDailyLimit", err)
	}
	until, _ := p.blocker.deadlineAt(time.Now())
	if !until.After(time.Now()) || until.After(nextUTCMidnight(time.Now())) {
		t.Fatalf("blocker until = %s, want next UTC midnight", until)
	}
}
