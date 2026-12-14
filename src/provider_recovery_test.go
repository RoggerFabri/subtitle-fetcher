package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

func TestProviderThrottleSharedWithProbeAndRetryQueue(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "local-test")
	mid := insertTestMedia(t, s, "Show", "series")
	const path = "/media/Show S02E03 Polly's Holiday.mkv"
	insertTestFile(t, s, mid, path, false)
	fid := onlyFileID(t, s)
	var calls atomic.Int32
	reset := time.Now().UTC().Truncate(time.Second).Add(8 * time.Hour)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Retry-After", reset.Format(http.TimeFormat))
		w.WriteHeader(http.StatusTooManyRequests)
		io.WriteString(w, `{"status":false,"error":"rate_limit"}`)
	}))
	defer upstream.Close()
	providers, err := s.loadProviders()
	if err != nil || len(providers) != 1 {
		t.Fatalf("load SubDL: %v, %v", providers, err)
	}
	p := providers[0].(*subdlProvider)
	p.base = upstream.URL
	p.hc = upstream.Client()
	s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: path}}, apiMedia{ID: mid, Name: "Show", Type: "series", ImdbID: "42"}, newActivityRun("retry"))
	attempts, _, outcome, due := fileRow(t, s.db, fid)
	if attempts != 0 || outcome != "error" || due != reset.Format(time.RFC3339) {
		t.Fatalf("burst throttle spent an attempt or ignored Retry-After: %d %q %q", attempts, outcome, due)
	}
	w := httptest.NewRecorder()
	s.handleTestProvider(w, httptest.NewRequest("POST", "/api/health/provider-test?provider=subdl", nil))
	var probe struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &probe); err != nil || probe.OK || probe.Error == "" || calls.Load() != 1 {
		t.Fatalf("probe bypassed throttle: %s (%d calls)", w.Body, calls.Load())
	}
	now := time.Now()
	trace := []providerAttempt{{"subdl", "error"}, {"wyzie", "timeout"}}
	if got := deferralOverride(trace, append(providers, &wyzieProvider{}), "", now); !got.Equal(now.Add(time.Hour)) {
		t.Fatalf("SubDL throttle postponed another provider's recovery: %v", got)
	}
}

func TestProviderPickerCancelsSubDLRequest(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "local-test")
	mid := insertTestMedia(t, s, "Show", "series")
	insertTestFile(t, s, mid, "/media/Show S02E03.mkv", false)
	path := "/api/search/file/" + strconv.FormatInt(onlyFileID(t, s), 10) + "?q=Show"
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	stopped := make(chan struct{})
	unblock := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cancel() // the user closed the picker with a search in progress
		select {
		case <-r.Context().Done():
			close(stopped)
		case <-unblock:
		}
	}))
	defer upstream.Close()
	defer close(unblock)
	p := s.subDL()
	p.base, p.hc = upstream.URL, upstream.Client()
	req := httptest.NewRequestWithContext(ctx, "POST", path, nil)
	req.SetPathValue("id", strconv.FormatInt(onlyFileID(t, s), 10)) // the router sets this; a direct call must too
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.handleSearchFile(httptest.NewRecorder(), req)
	}()
	deadline := time.After(2 * time.Second)
	for _, ch := range []chan struct{}{done, stopped} {
		select {
		case <-ch:
		case <-deadline:
			t.Fatal("canceled picker left a handler or SubDL search running")
		}
	}
}

func TestProviderShutdownDoesNotSpendRetry(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "local-test")
	mid := insertTestMedia(t, s, "Movie", "movie")
	const path = "/media/Movie.mkv"
	insertTestFile(t, s, mid, path, false)
	fid := onlyFileID(t, s)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.cancel()
		io.WriteString(w, `{"status":true,"subtitles":[]}`)
	}))
	defer upstream.Close()
	providers, err := s.loadProviders()
	if err != nil || len(providers) != 1 {
		t.Fatalf("load SubDL: %v, %v", providers, err)
	}
	p := providers[0].(*subdlProvider)
	p.base, p.hc = upstream.URL, upstream.Client()
	s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: path}}, apiMedia{ID: mid, Name: "Movie", Type: "movie", ImdbID: "42"}, newActivityRun("retry"))
	if attempts, last, _, due := fileRow(t, s.db, fid); attempts != 0 || last != "" || due != "" {
		t.Fatalf("shutdown wrote retry state: %d %q %q", attempts, last, due)
	}
}
