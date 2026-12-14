package main

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

const (
	peppaCatalogVideo = "Peppa.Pig.S08E52.House.Rules.1080p.WEBRip.mkv"
	peppaCatalogRow   = `{"attributes":{"feature_type":"Tvshow","title":"Peppa Pig","imdb_id":426769,"seasons":[{"season_number":8,"episodes":[{"episode_number":52,"title":"\"Peppa Pig\" House Rules","feature_id":813}]}]}}`
	peppaCatalog      = `{"data":[` + peppaCatalogRow + `]}`
)

type catalogTestTransport func(*http.Request) (int, string)

func (f catalogTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	status, body := f(r)
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func catalogTestProvider(transport catalogTestTransport) *openSubtitlesProvider {
	p := newOpenSubtitlesProvider("", "", "")
	p.cl = newClient("", "", "")
	p.cl.hc.Transport = transport
	p.cl.blocker = &p.blocker
	return p
}

func TestEpisodeCatalogTransientFailuresRecover(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"HTTP failure", http.StatusServiceUnavailable, "unavailable"},
		{"invalid JSON", http.StatusOK, `{"data":[`},
		{"trailing data", http.StatusOK, peppaCatalog + `null`},
		{"empty", http.StatusOK, `{"data":[]}`},
		{"wrong IMDb", http.StatusOK, strings.Replace(peppaCatalog, "426769", "42", 1)},
		{"ambiguous series", http.StatusOK, `{"data":[` + peppaCatalogRow + `,` + peppaCatalogRow + `]}`},
		{"no episodes", http.StatusOK, `{"data":[{"attributes":{"feature_type":"Tvshow","imdb_id":426769,"seasons":[]}}]}`},
		{"unusable episodes", http.StatusOK, strings.Replace(peppaCatalog, `"feature_id":813`, `"feature_id":0`, 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var peppaCalls, otherCalls int
				p := catalogTestProvider(func(r *http.Request) (int, string) {
					if r.URL.Path != "/api/v1/features" {
						t.Fatalf("unexpected request: %s", r.URL.Path)
					}
					switch r.URL.Query().Get("imdb_id") {
					case "426769":
						peppaCalls++
						if peppaCalls == 1 {
							return tc.status, tc.body
						}
						return http.StatusOK, peppaCatalog
					case "42":
						otherCalls++
						return http.StatusServiceUnavailable, "unavailable"
					default:
						t.Fatalf("unexpected series: %s", r.URL.Query().Get("imdb_id"))
						return 0, ""
					}
				})
				for _, series := range []string{"tt0426769", "42", "tt0426769", "42"} {
					if got := p.fetchAlternate(peppaCatalogVideo, series); got != "error" {
						t.Errorf("catalog failure for %s reported as %q", series, got)
					}
				}
				if peppaCalls != 1 || otherCalls != 1 {
					t.Fatalf("failures hammered catalog: Peppa=%d other=%d", peppaCalls, otherCalls)
				}
				time.Sleep(time.Minute)
				if got := p.fetchAlternate(peppaCatalogVideo, "tt0426769"); got != "" || peppaCalls != 2 {
					t.Fatalf("catalog did not recover after short backoff: outcome=%q requests=%d", got, peppaCalls)
				}
			})
		})
	}
}

func TestEpisodeCatalogCachesValidNonmatchesWithoutExtraSearch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		p := catalogTestProvider(func(r *http.Request) (int, string) {
			if r.URL.Path != "/api/v1/features" {
				t.Fatalf("catalog nonmatch started an alternate search: %s", r.URL.Path)
			}
			if r.URL.Query().Get("imdb_id") != "426769" {
				return http.StatusOK, `{"data":[]}`
			}
			calls++
			body := strings.Replace(peppaCatalog, `"feature_id":813}`, `"feature_id":813},`+
				`{"episode_number":50,"title":"Hiccups","feature_id":814},`+
				`{"episode_number":51,"title":"HICCUPS!","feature_id":0},`+
				`{"episode_number":55,"title":"Lost Keys","feature_id":0}`, 1)
			return http.StatusOK, body
		})
		for _, tc := range []struct {
			video, series, want string
		}{
			{peppaCatalogVideo, "0426769", ""},                // same numbering
			{"Other Show S01E01 Pilot.mkv", "42", "error"},    // another series' failed load
			{"Peppa Pig S08E60 House.mkv", "0426769", ""},     // not an exact title
			{"Peppa Pig S08E60 Hiccups.mkv", "0426769", ""},   // ambiguous even with an unusable duplicate
			{"Peppa Pig S08E60 Lost Keys.mkv", "0426769", ""}, // known title, but no usable feature
		} {
			if got := p.fetchAlternate(tc.video, tc.series); got != tc.want {
				t.Errorf("%s: outcome %q, want %q", tc.video, got, tc.want)
			}
			time.Sleep(time.Minute)
		}
		if calls != 1 {
			t.Errorf("valid catalog was not reused: %d Peppa requests, want one", calls)
		}
	})
}

func TestEpisodeCatalogAlternateSearchRejectsContradictoryCandidates(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := catalogTestProvider(func(r *http.Request) (int, string) {
			switch r.URL.Path {
			case "/api/v1/features":
				return http.StatusOK, strings.Replace(peppaCatalog, `"episode_number":52`, `"episode_number":50`, 1)
			case "/api/v1/subtitles":
				if q := r.URL.Query(); q.Get("id") != "813" || q.Get("languages") != "en" || q.Has("episode_number") || q.Has("season_number") {
					t.Fatalf("wrong alternate query: %v", q)
				}
				const details = `"parent_imdb_id":426769,"feature_id":813,"season_number":8,"episode_number":50,"parent_title":"Peppa Pig","title":"\"Peppa Pig\" House Rules"`
				const row = `{"attributes":{"release":"Peppa.Pig.S08E50","feature_details":{` + details + `},"files":[{"file_id":81}]}}`
				rows := []string{
					strings.Replace(row, `"parent_imdb_id":426769`, `"parent_imdb_id":42`, 1),
					strings.Replace(row, `"feature_id":813`, `"feature_id":814`, 1),
					strings.Replace(row, `"season_number":8`, `"season_number":7`, 1),
					strings.Replace(row, `"episode_number":50`, `"episode_number":51`, 1),
					strings.Replace(row, "House Rules", "House", 1),
					strings.Replace(row, "S08E50", "S08E51", 1),
					strings.Replace(row, `{"file_id":81}`, `{"file_id":81},{"file_id":82}`, 1),
					strings.Replace(row, `"file_id":81`, `"file_id":0`, 1),
					strings.Replace(row, `"file_id":81`, `"file_id":81.5`, 1),
				}
				return http.StatusOK, `{"data":[` + strings.Join(rows, ",") + `]}`
			default:
				t.Fatalf("contradictory candidates reached download: %s", r.URL.Path)
				return 0, ""
			}
		})
		if got := p.fetchAlternate(peppaCatalogVideo, "0426769"); got != "none" {
			t.Errorf("alternate search with only contradictory candidates returned %q, want none", got)
		}
	})
}
