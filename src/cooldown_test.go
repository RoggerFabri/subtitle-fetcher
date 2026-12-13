package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// The production bug: subdl and wyzie answer an exhausted DAILY quota with 429,
// and the providers retried after 3s/5s — a retry that can never succeed until
// the quota resets, burning hours of wall clock on one fetch batch. A daily-limit
// 429 must block the provider until the reset instead.

func TestDailyBlocker(t *testing.T) {
	now := time.Date(2026, 12, 12, 22, 0, 0, 0, time.UTC)
	var b dailyBlocker

	if b.blocked(now) {
		t.Fatal("fresh blocker must not block")
	}
	if !b.set(now.Add(time.Hour)) {
		t.Fatal("first set must report that it started a cooldown")
	}
	if !b.blocked(now) {
		t.Fatal("blocker set an hour ahead must block")
	}
	if b.blocked(now.Add(2 * time.Hour)) {
		t.Fatal("blocker must expire once its deadline passes")
	}
	if b.set(now.Add(30 * time.Minute)) {
		t.Fatal("a shorter deadline must not extend an existing cooldown")
	}
}

func TestNextUTCMidnight(t *testing.T) {
	// 23:30 in Dublin (UTC+0 in December) → next reset is 00:00 UTC the next day.
	now := time.Date(2026, 12, 12, 23, 30, 0, 0, time.FixedZone("GMT", 0))
	want := time.Date(2026, 12, 13, 0, 0, 0, 0, time.UTC)
	if got := nextUTCMidnight(now); !got.Equal(want) {
		t.Fatalf("nextUTCMidnight = %s, want %s", got, want)
	}
}

func TestParseResetAt(t *testing.T) {
	// Verbatim shape of wyzie's 429 body (1797120000 == 2026-12-13T00:00:00Z).
	body := []byte(`{"code":429,"message":"Daily request limit reached","details":"Daily limit of 1000 requests reached. Resets at midnight UTC.","upgrade":"https://sub.wyzie.io/checkout","reset_at":1797120000}`)
	got, ok := parseResetAt(body)
	if !ok {
		t.Fatal("parseResetAt must find reset_at in wyzie's body")
	}
	if want := time.Unix(1797120000, 0).UTC(); !got.Equal(want) {
		t.Fatalf("parseResetAt = %s, want %s", got, want)
	}
	if _, ok := parseResetAt([]byte(`{"error":"daily_limit"}`)); ok {
		t.Fatal("parseResetAt must report false when the field is absent")
	}
}

func TestIsDailyLimit(t *testing.T) {
	subdlBody := []byte(`{"status":false,"statusCode":429,"error":"daily_limit","message":"Daily Limit"}`)
	wyzieBody := []byte(`{"code":429,"message":"Daily request limit reached","reset_at":1797120000}`)
	burstBody := []byte(`{"error":"too_many_requests","message":"slow down"}`)

	if !isDailyLimit(http.StatusTooManyRequests, subdlBody) {
		t.Fatal("subdl's daily_limit 429 must count as a daily limit")
	}
	if !isDailyLimit(http.StatusTooManyRequests, wyzieBody) {
		t.Fatal("wyzie's daily-limit 429 must count as a daily limit")
	}
	if isDailyLimit(http.StatusTooManyRequests, burstBody) {
		t.Fatal("a burst-limit 429 must NOT count as a daily limit")
	}
	if isDailyLimit(http.StatusOK, subdlBody) {
		t.Fatal("only 429 can be a daily limit")
	}
}

func blockedSubdl(t *testing.T, hits *int) *subdlProvider {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*hits++
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":true,"subtitles":[]}`))
	}))
	t.Cleanup(srv.Close)
	p := &subdlProvider{apiKey: "test", hc: srv.Client(), base: srv.URL}
	p.blocker.set(time.Now().Add(time.Hour))
	return p
}

func TestSubdlSearchSkipsWhenBlocked(t *testing.T) {
	hits := 0
	p := blockedSubdl(t, &hits)
	res, err := p.search(map[string]string{"api_key": "test"})
	if err != errDailyLimit || res != nil {
		t.Fatalf("blocked search = (%v, %v), want daily limit", res, err)
	}
	if hits != 0 {
		t.Fatalf("blocked search made %d HTTP calls, want 0", hits)
	}
}

func TestSubdlDailyLimitBlocksAfterOneCall(t *testing.T) {
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"status":false,"statusCode":429,"error":"daily_limit","message":"Daily Limit"}`))
	}))
	t.Cleanup(srv.Close)
	p := &subdlProvider{apiKey: "test", hc: srv.Client(), base: srv.URL}

	before := time.Now()
	res, err := p.search(map[string]string{"api_key": "test"})
	if err != errDailyLimit || res != nil {
		t.Fatalf("daily-limit search = (%v, %v), want daily limit", res, err)
	}
	if hits != 1 {
		t.Fatalf("daily-limit search made %d HTTP calls (3s retry ran), want 1", hits)
	}
	until, blocked := p.blocker.deadline()
	if !blocked || !until.After(before) {
		t.Fatalf("blocker after daily 429: until=%s blocked=%v", until, blocked)
	}
}

func blockedWyzie(t *testing.T, hits *int) *wyzieProvider {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*hits++
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`[]`))
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "test", hc: srv.Client(), base: srv.URL}
	p.blocker.set(time.Now().Add(time.Hour))
	return p
}

func TestWyzieSearchSkipsWhenBlocked(t *testing.T) {
	hits := 0
	p := blockedWyzie(t, &hits)
	res, err := p.search("0426769", 4, 28, true)
	if err != errDailyLimit || res != nil {
		t.Fatalf("blocked search = (%v, %v), want daily limit", res, err)
	}
	if hits != 0 {
		t.Fatalf("blocked search made %d HTTP calls, want 0", hits)
	}
}

func TestWyzieDailyLimitBlocksUntilResetAt(t *testing.T) {
	hits := 0
	// Relative, not a hardcoded epoch: the production reset_at this mirrors
	// (2026-12-13T00:00Z) went stale at midnight and the blocker read inactive.
	resetAt := time.Now().Add(2 * time.Hour).Unix()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.WriteHeader(http.StatusTooManyRequests)
		fmt.Fprintf(w, `{"code":429,"message":"Daily request limit reached","details":"Daily limit of 1000 requests reached. Resets at midnight UTC.","reset_at":%d}`, resetAt)
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "test", hc: srv.Client(), base: srv.URL}

	res, err := p.search("0426769", 4, 28, true)
	if err != errDailyLimit || res != nil {
		t.Fatalf("daily-limit search = (%v, %v), want daily limit", res, err)
	}
	if hits != 1 {
		t.Fatalf("daily-limit search made %d HTTP calls (5s retry ran), want 1", hits)
	}
	until, blocked := p.blocker.deadline()
	if !blocked {
		t.Fatal("blocker must be active after wyzie's daily 429")
	}
	if want := time.Unix(resetAt, 0).UTC(); !until.Equal(want) {
		t.Fatalf("blocker until = %s, want reset_at %s", until, want)
	}
}

func TestWyzieBurst429StillRetries(t *testing.T) {
	// Guard the existing behavior: a 429 without a daily marker keeps the
	// single 5s retry. Asserting the retry happened, not its duration.
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if hits == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"code":429,"message":"slow down"}`))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`[]`))
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "test", hc: srv.Client(), base: srv.URL}

	res, err := p.search("0426769", 4, 28, true)
	if err != nil {
		t.Fatalf("burst 429 retry failed: %v", err)
	}
	if res == nil || len(res) != 0 {
		t.Fatalf("burst 429 retry = %v, want empty slice from 2nd call", res)
	}
	if hits != 2 {
		t.Fatalf("burst 429 made %d calls, want 2 (retry preserved)", hits)
	}
}
