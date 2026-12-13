package main

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// Each provider maps its internals onto the (bool, outcome) contract:
// error branch → "error", zero results → "none", cooldown-blocked → "quota"
// with zero HTTP calls. The success path downloads from a hardcoded host and
// is not exercised here; the aggregation fakes (fetch_test.go) cover its shape.

func TestSubdlOutcome(t *testing.T) {
	var mu sync.Mutex
	var status int
	var body string
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	p := &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}
	fetch := func() (bool, string) {
		return p.FetchSubtitle("/media/Peppa Pig S04E28.mkv", "Peppa Pig", nil, "0426769", "series", &mu)
	}

	status, body = http.StatusInternalServerError, `{"error":"boom"}`
	if ok, outcome := fetch(); ok || outcome != "error" {
		t.Fatalf("500 → (%v, %q), want (false, \"error\")", ok, outcome)
	}

	hits = 0
	status, body = http.StatusOK, `{"status":true,"subtitles":[]}`
	if ok, outcome := fetch(); ok || outcome != "none" {
		t.Fatalf("empty 200 → (%v, %q), want (false, \"none\")", ok, outcome)
	}

	hits = 0
	p.blocker.set(time.Now().Add(time.Hour))
	if ok, outcome := fetch(); ok || outcome != "quota" {
		t.Fatalf("blocked → (%v, %q), want (false, \"quota\")", ok, outcome)
	}
	if hits != 0 {
		t.Fatalf("blocked fetch made %d HTTP calls, want 0", hits)
	}
}

func TestWyzieOutcome(t *testing.T) {
	var mu sync.Mutex
	var status int
	var body string
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}
	fetch := func() (bool, string) {
		return p.FetchSubtitle("/media/Peppa Pig S04E28.mkv", "Peppa Pig", nil, "0426769", "series", &mu)
	}

	status, body = http.StatusInternalServerError, `{"error":"boom"}`
	if ok, outcome := fetch(); ok || outcome != "error" {
		t.Fatalf("500 → (%v, %q), want (false, \"error\")", ok, outcome)
	}

	hits = 0
	status, body = http.StatusBadRequest, `{"message":"No subtitles found"}` // wyzie's 400 = empty
	if ok, outcome := fetch(); ok || outcome != "none" {
		t.Fatalf("400 → (%v, %q), want (false, \"none\")", ok, outcome)
	}

	hits = 0
	p.blocker.set(time.Now().Add(time.Hour))
	if ok, outcome := fetch(); ok || outcome != "quota" {
		t.Fatalf("blocked → (%v, %q), want (false, \"quota\")", ok, outcome)
	}
	if hits != 0 {
		t.Fatalf("blocked fetch made %d HTTP calls, want 0", hits)
	}
}
