package main

import (
	"sync"
	"testing"
)

// fetchWithProviders aggregates per-provider outcomes: first success wins,
// otherwise "error" beats "none" (a provider that erred is not the same as one
// that simply found nothing).

type fakeProvider struct {
	name    string
	ok      bool
	outcome string
	called  int
}

func (f *fakeProvider) Name() string { return f.name }
func (f *fakeProvider) Open() error  { return nil }
func (f *fakeProvider) Close()       {}
func (f *fakeProvider) FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string) {
	f.called++
	return f.ok, f.outcome
}
func (f *fakeProvider) SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error) {
	return nil, nil
}
func (f *fakeProvider) DownloadCandidate(handle, videoPath string) (string, error) { return "", nil }

func TestFetchWithProvidersOutcome(t *testing.T) {
	var mu sync.Mutex

	t.Run("all none", func(t *testing.T) {
		a, b := &fakeProvider{name: "a", outcome: "none"}, &fakeProvider{name: "b", outcome: "none"}
		ok, outcome := fetchWithProviders("/v.mkv", "Show", nil, "1", "movie", []subtitleProvider{a, b}, &mu, nil)
		if ok || outcome != "none" {
			t.Fatalf("got (%v, %q), want (false, \"none\")", ok, outcome)
		}
	})

	t.Run("error beats none", func(t *testing.T) {
		a, b := &fakeProvider{name: "a", outcome: "error"}, &fakeProvider{name: "b", outcome: "none"}
		ok, outcome := fetchWithProviders("/v.mkv", "Show", nil, "1", "movie", []subtitleProvider{a, b}, &mu, nil)
		if ok || outcome != "error" {
			t.Fatalf("got (%v, %q), want (false, \"error\")", ok, outcome)
		}
		if b.called != 1 {
			t.Fatal("an error must not stop the remaining providers")
		}
	})

	t.Run("success short-circuits", func(t *testing.T) {
		a, b := &fakeProvider{name: "a", ok: true}, &fakeProvider{name: "b", outcome: "none"}
		ok, outcome := fetchWithProviders("/v.mkv", "Show", nil, "1", "movie", []subtitleProvider{a, b}, &mu, nil)
		if !ok || outcome != "" {
			t.Fatalf("got (%v, %q), want (true, \"\")", ok, outcome)
		}
		if b.called != 0 {
			t.Fatalf("later provider called %d times after success", b.called)
		}
	})
}
