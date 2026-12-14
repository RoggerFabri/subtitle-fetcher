package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestEpisodeFallbackAfterAllNumberedSearches(t *testing.T) {
	var mu sync.Mutex
	path := filepath.Join(t.TempDir(), "Peppa.Pig.S08E52.House.Rules.1080p.WEBRip.mkv")
	other := &fakeProvider{name: "second", ok: true, outcome: "none"}
	var catalogCalls atomic.Int32
	p, _ := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch r.URL.Path {
		case "/features":
			catalogCalls.Add(1)
			if q.Get("imdb_id") != "426769" || q.Get("type") != "tvshow" {
				t.Errorf("unexpected fallback: %v", q)
			}
			fmt.Fprint(w, `{"data":[{"attributes":{"feature_type":"Tvshow","title":"Peppa Pig","imdb_id":426769,"seasons":[{"season_number":8,"episodes":[{"episode_number":50,"title":"\"Peppa Pig\" House Rules","feature_id":813}]}]}}]}`)
		case "/subtitles":
			if q.Get("id") == "" {
				if q.Get("episode_number") != "52" {
					t.Errorf("wrong normal query: %v", q)
				}
				// A popular result for a different episode cannot win the normal search.
				fmt.Fprint(w, `{"data":[{"attributes":{"release":"Peppa.Pig.S08E51","feature_details":{"parent_imdb_id":426769,"season_number":8,"episode_number":51,"title":"Other"},"files":[{"file_id":12}]}}]}`)
				return
			}
			if q.Get("id") != "813" || q.Has("episode_number") || q.Has("season_number") {
				t.Errorf("wrong fallback query: %v", q)
			}
			fmt.Fprint(w, `{"data":[{"attributes":{"release":"Peppa.Pig.S08E50","feature_details":{"feature_type":"Episode","feature_id":813,"parent_imdb_id":426769,"parent_title":"Peppa Pig","season_number":8,"episode_number":50,"title":"\"Peppa Pig\" House Rules"},"files":[{"file_id":81}]}}]}`)
		case "/download":
			var req struct {
				ID int `json:"file_id"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ID != 81 {
				t.Errorf("wrong download %d: %v", req.ID, err)
			}
			fmt.Fprintf(w, `{"link":"http://%s/sub.srt"}`, r.Host)
		case "/sub.srt":
			fmt.Fprint(w, "House Rules")
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
		}
	})
	var trace []providerAttempt
	fetch := func() bool {
		trace = nil
		ok, _ := fetchWithProviders(path, "Peppa Pig", []string{"peppa"}, "0426769", "series", []subtitleProvider{p, other}, &mu, &trace)
		return ok
	}
	if !fetch() || other.called != 1 || catalogCalls.Load() != 0 || len(trace) != 2 || trace[1].Outcome != "downloaded" {
		t.Fatalf("numbered winner preempted: %+v", trace)
	}
	other.ok = false
	if !fetch() || other.called != 2 || catalogCalls.Load() != 1 || len(trace) != 3 || trace[2].Provider != "opensubtitles" || trace[2].Outcome != "downloaded" {
		t.Fatalf("alternate search failed: %+v", trace)
	}
	if data, err := os.ReadFile(subtitlePath(path)); err != nil || string(data) != "House Rules" {
		t.Fatalf("wrong subtitle %q: %v", data, err)
	}
}

func TestEpisodeFallbackRefusesUnverifiedMatches(t *testing.T) {
	p, hits := osProviderAt(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected provider request: %s", r.URL.Path)
	})
	for _, name := range []string{"Show S01E39E40 Two Stories.mkv", "Show S01E01 1080p.WEBRip.mkv", "Show S00E01 Special.mkv", "Show - Pilot.mkv"} {
		if got := p.fetchAlternate(name, "42"); got != "" {
			t.Errorf("%s: unexpected fallback: %s", name, got)
		}
	}
	p.blocker.set(time.Now().Add(time.Hour))
	if got := p.fetchAlternate("Show S01E03 House Rules.mkv", "42"); got != "" || *hits != 0 {
		t.Errorf("blocked fallback: %s, %d requests", got, *hits)
	}
}

func TestNumberedEpisodeRejectsContradictoryMetadata(t *testing.T) {
	var rows []map[string]any
	err := json.Unmarshal([]byte(`[
		{"attributes":{"feature_details":{"parent_imdb_id":426769,"title":"Other"},"files":[{"file_id":1}]}},
		{"attributes":{"feature_details":{"parent_imdb_id":1,"title":"House Rules"},"files":[{"file_id":2}]}},
		{"attributes":{"feature_details":{"episode_number":50,"title":"House Rules"},"files":[{"file_id":3}]}},
		{"attributes":{"feature_details":{"parent_imdb_id":426769,"episode_number":52,"title":"House Rules"},"files":[{"file_id":4}]}},
		{"attributes":{"feature_details":{"parent_imdb_id":426769,"episode_number":52,"parent_title":"Peppa Pig","title":"\"Peppa Pig\" House Rules"},"files":[{"file_id":5}]}},
		{"attributes":{"feature_details":{"parent_imdb_id":426769,"episode_number":52,"parent_title":"Peppa Pig","title":"\"Other\" House Rules"},"files":[{"file_id":6}]}}
	]`), &rows)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := numberedSubtitles(rows, "Peppa Pig S08E52 House Rules", "0426769", "House Rules", 8, 52)
	if len(got) != 2 {
		t.Fatalf("expected bare and show-prefixed titles: %v", got)
	}
	for i, row := range got {
		if id, _ := fileID(row); id != 4+i {
			t.Fatalf("selected conflicting release %d", id)
		}
	}
}

// The live API omits feature_type when the request already filters
// type=tvshow, and lowercases the show title while episode titles keep the
// quoted prefix capitalised (both observed for imdb_id=426769 on 2026-12-14).
func TestEpisodeCatalogMatchesLiveAPIQuirks(t *testing.T) {
	const data = `{"data":[{"attributes":{"title":"peppa pig","imdb_id":426769,"seasons":[{"season_number":8,"episodes":[{"episode_number":50,"title":"\"Peppa Pig\" House Rules","feature_id":813}]}]}}]}`
	index, err := readEpisodeIndex(strings.NewReader(data), 426769)
	if err != nil || index["house rules"].featureID != 813 {
		t.Fatalf("live-shape catalog: %v, %v", index, err)
	}
}

func TestEpisodeCatalogRequiresUniqueTitle(t *testing.T) {
	const data = `{"data":[{"attributes":{"feature_type":"Tvshow","title":"Peppa Pig","imdb_id":426769,"seasons":[{"season_number":8,"episodes":[{"episode_number":50,"title":"House Rules","feature_id":813},{"episode_number":10,"title":"Hiccups","feature_id":999}]},{"season_number":1,"episodes":[{"episode_number":11,"title":"HICCUPS!","feature_id":111}]}]}}]}`
	index, err := readEpisodeIndex(strings.NewReader(data), 426769)
	if err != nil || index["house rules"].featureID != 813 || index["hiccups"].featureID != 0 || index["house"].featureID != 0 {
		t.Fatalf("index: %v, %v", index, err)
	}
	other, err := readEpisodeIndex(strings.NewReader(data), 999)
	if err != nil || len(other) != 0 {
		t.Fatalf("wrong show accepted: %v, %v", other, err)
	}
}
