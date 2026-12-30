package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// Episode matching is boundary-safe and strict: one parser (parseEpisodeRef)
// feeds parseSeasonEpisode, episodeTitleFromStem, multiEpisode and
// episodeCompatible. False positives like 1920x1080 and 10bit x265 must never
// parse as season/episode, E13 must never match E139, 1x05 never 11x05, and
// bundles (S01E39E40) are a distinct episode set from S01E39 / S01E39E41.

func TestParseSeasonEpisodeBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name            string
		season, episode int
		ok              bool
	}{
		{"Peppa.Pig.S08E52.House.Rules.1080p.WEBRip.10bit.EAC3.2.0.x265-iVy", 8, 52, true},
		{"Show.S1E5", 1, 5, true},
		{"Show.1x05", 1, 5, true},
		{"Peppa Pig S01E05 Hiccups", 1, 5, true}, // local stem
		{"peppa_pig_s01e05_hiccups", 1, 5, true}, // local stem
		{"Show - S01E05 - Hiccups", 1, 5, true},  // local stem
		{"Show.S01E13", 1, 13, true},             // E13 stays 13 …
		{"Show.S01E139", 1, 139, true},           // … not 13 inside E139
		{"Show.11x05", 11, 5, true},              // 1x05 is not inside 11x05
		{"Show.S01E39E40", 1, 39, true},          // bundle: first episode
		{"Show.S01E39-E40", 1, 39, true},         // range: first episode
		{"Show.1920x1080.x265", 0, 0, false},     // resolution, not season/episode
		{"Show.10bit.x265.H264", 0, 0, false},    // codec tags
		{"House.Rules.1080p", 0, 0, false},       // no token at all
		{"Show.S00E05", 0, 5, true},              // specials parse as season 0
		{"Carrie S01 E01", 1, 1, true},           // separated S and E
		{"Loki.S01.E01.Glorious.Purpose", 1, 1, true},
		{"Show - S01 - E02 - Title", 1, 2, true},
		{"Futurama.S01E04Loves.Labors.Lost", 1, 4, true}, // title glued on
		{"Show.S01E05v2.1080p", 1, 5, true},
		{"Show.S01E01-10bit.x265", 1, 1, true}, // codec tag, not a range
		{"Show Season 1 Episode 3 Hiccups", 1, 3, true},
		{"Show.Season.02.Ep.13", 2, 13, true},
		{"Show Season 1 Episodes 1-8", 0, 0, false}, // packs
		{"Show Season 1 Episode 1-8", 0, 0, false},
		{"Show Season 1 1080p", 0, 0, false},
		{"[Judas] Ergo Proxy - 03", 0, 0, false}, // only its folder can tell
	} {
		s, e, ok := parseSeasonEpisode(tc.name)
		if s != tc.season || e != tc.episode || ok != tc.ok {
			t.Errorf("parseSeasonEpisode(%q) = (%d, %d, %v), want (%d, %d, %v)",
				tc.name, s, e, ok, tc.season, tc.episode, tc.ok)
		}
	}
}

func TestMultiEpisode(t *testing.T) {
	for _, tc := range []struct {
		stem string
		want bool
	}{
		{"Show.S01E39E40", true},
		{"Show.S01E39-E40", true},
		{"Show.S01E39E41", true},
		{"Show.S01E01-E03", true},
		{"Show.S01 E01-E03", true},
		{"Show.S01E01-E03Title", true},
		{"Show.S01E01-10bit", false},
		{"Show.S01E39", false},
		{"Show.S01E139", false},
		{"Show.1x05", false},
		{"House.Rules", false},
	} {
		if got := multiEpisode(tc.stem); got != tc.want {
			t.Errorf("multiEpisode(%q) = %v, want %v", tc.stem, got, tc.want)
		}
	}
}

func TestEpisodeCompatible(t *testing.T) {
	for _, tc := range []struct {
		stem, release string
		want          bool
	}{
		// Explicit correct episode, either notation.
		{"Peppa.Pig.S08E52.House.Rules.1080p", "Peppa.Pig.S08E52.Hiccups.1080p", true},
		{"Show.S01E13.1080p", "Show.1x13.Hiccups", true},
		// Boundary and season strictness.
		{"Show.S01E13.1080p", "Show.S01E139.1080p", false},
		{"Show.S01E13.1080p", "Show.S01E14.1080p", false},
		{"Show.1x05", "Show.11x05", false},
		{"Show.11x05", "Show.1x05", false},
		{"Show.S02E13", "Show.S01E13", false},
		{"Carrie S01 E01", "Carrie.S01E01.1080p", true},
		{"Carrie S01 E01", "Carrie.S01.E02.1080p", false},
		{"Show.S01E03", "Show Season 1 Episode 4", false},
		// Unnumbered releases: only for a normal single numbered target.
		{"Show.S01E13", "Peppa Pig Hiccups 1080p", true},
		{"Show.S00E05", "Peppa Pig Special", false},  // specials excluded
		{"Show.Hiccups", "Show Hiccups", false},      // unnumbered target excluded
		{"Show.S01E13", "Show.1920x1080.x265", true}, // resolution is not a number: unnumbered
		// Bundles need the exact episode set.
		{"Show.S01E39E40", "Show.S01E39E40.1080p", true},
		{"Show.S01E39E40", "Show.S01E39-E40.1080p", true},
		{"Show.S01E39E40", "Show.S01E39.1080p", false},
		{"Show.S01E39E40", "Show.S01E40.1080p", false},
		{"Show.S01E39E40", "Show.S01E39E41.1080p", false},
		{"Show.S01E39 E40", "Show.S01E39", false},
		{"Show.S01E39", "Show.S01E39.E40", false},
		{"Show.S00E05", "Show.S00E05", true},
	} {
		if got := episodeCompatible(tc.stem, tc.release); got != tc.want {
			t.Errorf("episodeCompatible(%q, %q) = %v, want %v", tc.stem, tc.release, got, tc.want)
		}
	}
}

func TestEpisodeTitleFromStem(t *testing.T) {
	for _, tc := range []struct{ stem, want string }{
		{"Peppa.Pig.S08E52.House.Rules.1080p.WEBRip.10bit.EAC3.2.0.x265-iVy", "House Rules"},
		{"Show.S01E01.A.New.Day.1080p.WEB.x265", "A New Day"},
		{"Show.S01E02.Spider.Web.1080p.WEB.x265", "Spider Web"},
		{"Show.S01E02.The.Final.Cut.Part.2.1080p", "The Final Cut Part 2"},
		{"Show.S01E02(1080p Web x265)", ""},
		{"Show.S01E03.Hiccups.1080p.WEB.x265", "Hiccups"},
		{"Show.1x05.Hiccups", "Hiccups"},
		{"Futurama.S01E04Loves.Labors.Lost.in.Space.DVDRip.x264", "Loves Labors Lost in Space"},
		{"Show.S01E05v2.Hiccups.1080p", "Hiccups"},
		{"Show Season 1 Episode 3 Hiccups 1080p", "Hiccups"},
		{"Peppa Pig - S01E05 - Hiccups 1080p", "Hiccups"},
		{"peppa_pig_s01e05_hiccups", "hiccups"},
		{"Show.S01E13.1080p.WEBRip.x265", ""}, // metadata only
		{"Show.S01E13.", ""},
		{"Show.S01E39E40.Two.Episodes", ""}, // bundle: no single title
		{"Show.S01E39-E40", ""},
	} {
		if got := episodeTitleFromStem(tc.stem); got != tc.want {
			t.Errorf("episodeTitleFromStem(%q) = %q, want %q", tc.stem, got, tc.want)
		}
	}
}

func TestChooseEpisodeResult(t *testing.T) {
	stem := "Show.S01E13.1080p"
	if got := chooseEpisodeResult(stem, []string{"Show.S01E14", "Show.S01E139"}, nil); got != -1 {
		t.Errorf("wrong-episode-only must refuse, got %d", got)
	}
	if got := chooseEpisodeResult(stem, []string{"Show.S01E14", "Peppa Pig 1080p"}, nil); got != 1 {
		t.Errorf("unnumbered fallback for single target, got %d", got)
	}
	if got := chooseEpisodeResult(stem, []string{"Show.S01E14", "Show.S01E13", "Peppa Pig"}, nil); got != 1 {
		t.Errorf("explicit must beat unnumbered, got %d", got)
	}
	if got := chooseEpisodeResult(stem, []string{"Show.S01E13.other", "Show.S01E13.eng"}, []string{"eng"}); got != 1 {
		t.Errorf("keyword preference, got %d", got)
	}
	if got := chooseEpisodeResult("Show.Hiccups", []string{"Show.S01E20", "b"}, nil); got != -1 {
		t.Errorf("unnumbered series cannot pick a random episode, got %d", got)
	}
	if got := chooseEpisodeResult("", []string{"a", "b"}, []string{"b"}); got != 1 {
		t.Errorf("movie keyword choice lost, got %d", got)
	}
}

// --- ZIP season-pack safety ---

func srtZip(t *testing.T, entries ...[2]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, e := range entries {
		w, err := zw.Create(e[0])
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fmt.Fprint(w, e[1]); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestExtractSRTForStem(t *testing.T) {
	one := srtZip(t, [2]string{"Show.S01E13.srt", "thirteen"})
	if got, err := extractSRTForStem(one, "Show.S01E13"); err != nil || string(got) != "thirteen" {
		t.Fatalf("single entry: (%q, %v)", got, err)
	}
	unnamed := srtZip(t, [2]string{"subtitle.srt", "fine"})
	if got, err := extractSRTForStem(unnamed, "Show.S01E13"); err != nil || string(got) != "fine" {
		t.Fatalf("single unnamed entry: (%q, %v)", got, err)
	}
	conflict := srtZip(t, [2]string{"Show.S01E14.srt", "wrong"})
	if _, err := extractSRTForStem(conflict, "Show.S01E13"); err == nil {
		t.Fatal("single entry for a different episode must be refused")
	}
	pack := srtZip(t,
		[2]string{"Show.S01E14.srt", "wrong"},
		[2]string{"Show.S01E13.srt", "right"})
	if got, err := extractSRTForStem(pack, "Show.S01E13"); err != nil || string(got) != "right" {
		t.Fatalf("season pack: (%q, %v)", got, err)
	}
	ambiguous := srtZip(t,
		[2]string{"Show.S01E13.srt", "a"},
		[2]string{"Show.S01E13.disc2.srt", "b"})
	if _, err := extractSRTForStem(ambiguous, "Show.S01E13"); err == nil {
		t.Fatal("ambiguous pack must be refused")
	}
	none := srtZip(t, [2]string{"readme.txt", "x"})
	if _, err := extractSRTForStem(none, "Show.S01E13"); err == nil {
		t.Fatal("ZIP without SRT must error")
	}
}

// --- provider automatic paths refuse wrong results (httptest, no live calls) ---

// dlRewrite redirects requests to the hardcoded SubDL download host at the
// test server, so the automatic path's full download can be exercised.
type dlRewrite struct{ host string }

func (t dlRewrite) RoundTrip(r *http.Request) (*http.Response, error) {
	r2 := r.Clone(context.Background())
	r2.URL.Scheme = "http"
	r2.URL.Host = t.host
	return http.DefaultTransport.RoundTrip(r2)
}

func subdlSubtitle(release, zipName string) map[string]any {
	return map[string]any{"release_name": release, "url": "/zip?n=" + zipName}
}

func runSubdlScenario(t *testing.T, stem string, subtitles []map[string]any, zips map[string][]byte) (ok bool, outcome, saved string, apiHits, dlHits int) {
	t.Helper()
	dir := t.TempDir()
	video := filepath.Join(dir, stem+".mkv")
	if err := os.WriteFile(video, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			apiHits++
			_ = json.NewEncoder(w).Encode(map[string]any{"status": true, "subtitles": subtitles})
		case "/zip":
			dlHits++
			data, ok := zips[r.URL.Query().Get("n")]
			if !ok {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write(data)
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
		}
	}))
	t.Cleanup(srv.Close)
	p := &subdlProvider{
		apiKey: "k",
		hc:     &http.Client{Transport: dlRewrite{strings.TrimPrefix(srv.URL, "http://")}},
		base:   srv.URL,
	}
	ok, outcome = p.FetchSubtitle(video, "Peppa Pig", nil, "0426769", "series", &sync.Mutex{})
	if data, err := os.ReadFile(subtitlePath(video)); err == nil {
		saved = string(data)
	} else if !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return ok, outcome, saved, apiHits, dlHits
}

func TestSubdlAutoEpisodeSelection(t *testing.T) {
	zips := map[string][]byte{
		"e14":   srtZip(t, [2]string{"Peppa.Pig.S01E14.srt", "wrong14"}),
		"e139":  srtZip(t, [2]string{"Peppa.Pig.S01E139.srt", "wrong139"}),
		"ok":    srtZip(t, [2]string{"Peppa.Pig.S01E13.Hiccups.srt", "right"}),
		"unnum": srtZip(t, [2]string{"Peppa.Pig.srt", "unnumbered"}),
		"pack":  srtZip(t, [2]string{"Peppa.Pig.S01E14.srt", "wrong14"}, [2]string{"Peppa.Pig.S01E13.srt", "packRight"}),
		"badpk": srtZip(t, [2]string{"Peppa.Pig.S01E14.srt", "wrong14"}),
	}

	t.Run("refuses other numbered episodes", func(t *testing.T) {
		ok, outcome, saved, apiHits, dlHits := runSubdlScenario(t, "Peppa.Pig.S01E13",
			[]map[string]any{subdlSubtitle("Peppa.Pig.S01E14.1080p", "e14"), subdlSubtitle("Peppa.Pig.S01E139.1080p", "e139")}, zips)
		if ok || outcome != "none" || saved != "" || dlHits != 0 || apiHits != 1 {
			t.Fatalf("got (%v, %q, %q, api %d, dl %d), want (false, none, no file, api 1, dl 0)", ok, outcome, saved, apiHits, dlHits)
		}
	})

	t.Run("explicit correct beats wrong and unnumbered", func(t *testing.T) {
		ok, outcome, saved, _, dlHits := runSubdlScenario(t, "Peppa.Pig.S01E13",
			[]map[string]any{subdlSubtitle("Peppa.Pig.S01E14.1080p", "e14"), subdlSubtitle("Peppa Pig 1080p", "unnum"), subdlSubtitle("Peppa.Pig.S01E13.Hiccups.1080p", "ok")}, zips)
		if !ok || outcome != "" || saved != "right" || dlHits != 1 {
			t.Fatalf("got (%v, %q, %q, dl %d), want (true, downloaded, right, dl 1)", ok, outcome, saved, dlHits)
		}
	})

	t.Run("unnumbered fallback for single target", func(t *testing.T) {
		ok, outcome, saved, _, _ := runSubdlScenario(t, "Peppa.Pig.S01E13",
			[]map[string]any{subdlSubtitle("Peppa.Pig.S01E14.1080p", "e14"), subdlSubtitle("Peppa Pig 1080p", "unnum")}, zips)
		if !ok || outcome != "" || saved != "unnumbered" {
			t.Fatalf("got (%v, %q, %q), want (true, downloaded, unnumbered)", ok, outcome, saved)
		}
	})

	t.Run("season pack writes only the matching SRT", func(t *testing.T) {
		ok, _, saved, _, _ := runSubdlScenario(t, "Peppa.Pig.S01E13",
			[]map[string]any{subdlSubtitle("Peppa.Pig.S01E13.Complete.1080p", "pack")}, zips)
		if !ok || saved != "packRight" {
			t.Fatalf("got (%v, %q), want (true, packRight)", ok, saved)
		}
	})

	t.Run("pack without the episode never writes", func(t *testing.T) {
		ok, outcome, saved, _, _ := runSubdlScenario(t, "Peppa.Pig.S01E13",
			[]map[string]any{subdlSubtitle("Peppa.Pig.S01E13.Complete.1080p", "badpk")}, zips)
		if ok || outcome != "error" || saved != "" {
			t.Fatalf("got (%v, %q, %q), want (false, error, no file)", ok, outcome, saved)
		}
	})
}

// The manual picker must save the video's own episode from a season ZIP, and
// leave an existing subtitle alone when it cannot tell which member that is.
func TestSubdlPickerZipSelection(t *testing.T) {
	const existing = "existing subtitle"
	for _, tc := range []struct {
		name, stem string
		entries    [][2]string
		want       string // empty: an error, and the existing file is untouched
	}{
		{"season pack picks the video's episode", "Show.S01E13",
			[][2]string{{"Show.S01E01.srt", "one"}, {"Show.S01E13.srt", "thirteen"}}, "thirteen"},
		{"season pack without the episode", "Show.S01E13",
			[][2]string{{"Show.S01E01.srt", "one"}, {"Show.S01E02.srt", "two"}}, ""},
		{"several members match", "Show.S01E13",
			[][2]string{{"Show.S01E13.srt", "a"}, {"Show.S01E13.sdh.srt", "b"}}, ""},
		{"season pack for an unnumbered episode", "Show.Christmas.Special",
			[][2]string{{"Show.S01E01.srt", "one"}, {"Show.S01E02.srt", "two"}}, ""},
		{"movie with several members takes the first", "Film.2020.1080p",
			[][2]string{{"readme.txt", "x"}, {"Film.srt", "film"}, {"Film.sdh.srt", "sdh"}}, "film"},
		{"single member for a special", "Show.S00E05",
			[][2]string{{"Show.Special.srt", "special"}}, "special"},
		{"single member for an unnumbered episode", "Show.Christmas.Special",
			[][2]string{{"Show.S00E05.srt", "special"}}, "special"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			archive := srtZip(t, tc.entries...)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write(archive)
			}))
			defer srv.Close()
			p := &subdlProvider{hc: &http.Client{Transport: dlRewrite{strings.TrimPrefix(srv.URL, "http://")}}}

			video := filepath.Join(t.TempDir(), tc.stem+".mkv")
			sub := strings.TrimSuffix(video, ".mkv") + ".srt"
			if err := os.WriteFile(sub, []byte(existing), 0o644); err != nil {
				t.Fatal(err)
			}
			name, err := p.DownloadCandidate("/subtitle/pick.zip", video)
			saved, readErr := os.ReadFile(sub)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if tc.want == "" {
				if err == nil || string(saved) != existing {
					t.Fatalf("got (%q, %v) with %q on disk, want an error and the existing file untouched", name, err, saved)
				}
				return
			}
			if err != nil || name != filepath.Base(sub) || string(saved) != tc.want {
				t.Fatalf("got (%q, %v) with %q on disk, want %q saved", name, err, saved, tc.want)
			}
		})
	}
}

func runWyzieScenario(t *testing.T, stem string, releases map[string]string) (ok bool, outcome, saved string, apiHits, dlHits int) {
	t.Helper()
	dir := t.TempDir()
	video := filepath.Join(dir, stem+".mkv")
	if err := os.WriteFile(video, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	var srv *httptest.Server // handler builds absolute download URLs from srv.URL
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			apiHits++
			out := make([]map[string]any, 0, len(releases))
			for name, release := range releases {
				out = append(out, map[string]any{
					"release": release, "format": "srt", "language": "en",
					"url": srv.URL + "/dl?n=" + name,
				})
			}
			_ = json.NewEncoder(w).Encode(out)
		case "/dl":
			dlHits++
			fmt.Fprintf(w, "sub-for-%s", r.URL.Query().Get("n"))
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
		}
	}))
	t.Cleanup(srv.Close)
	p := &wyzieProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}
	ok, outcome = p.FetchSubtitle(video, "Peppa Pig", nil, "0426769", "series", &sync.Mutex{})
	if data, err := os.ReadFile(subtitlePath(video)); err == nil {
		saved = string(data)
	} else if !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return ok, outcome, saved, apiHits, dlHits
}

func TestWyzieAutoEpisodeSelection(t *testing.T) {
	t.Run("refuses other numbered episodes", func(t *testing.T) {
		ok, outcome, saved, apiHits, dlHits := runWyzieScenario(t, "Peppa.Pig.S01E13",
			map[string]string{"e14": "Peppa.Pig.S01E14.1080p", "e139": "Peppa.Pig.S01E139.1080p"})
		if ok || outcome != "none" || saved != "" || dlHits != 0 || apiHits != 1 {
			t.Fatalf("got (%v, %q, %q, api %d, dl %d), want (false, none, no file, api 1, dl 0)", ok, outcome, saved, apiHits, dlHits)
		}
	})

	t.Run("explicit correct beats wrong and unnumbered", func(t *testing.T) {
		ok, outcome, saved, _, _ := runWyzieScenario(t, "Peppa.Pig.S01E13",
			map[string]string{"e14": "Peppa.Pig.S01E14.1080p", "unnum": "Peppa Pig 1080p", "ok": "Peppa.Pig.S01E13.Hiccups.1080p"})
		if !ok || outcome != "" || saved != "sub-for-ok" {
			t.Fatalf("got (%v, %q, %q), want (true, downloaded, sub-for-ok)", ok, outcome, saved)
		}
	})

	t.Run("unnumbered fallback for single target", func(t *testing.T) {
		ok, outcome, saved, _, _ := runWyzieScenario(t, "Peppa.Pig.S01E13",
			map[string]string{"e14": "Peppa.Pig.S01E14.1080p", "unnum": "Peppa Pig 1080p"})
		if !ok || outcome != "" || saved != "sub-for-unnum" {
			t.Fatalf("got (%v, %q, %q), want (true, downloaded, sub-for-unnum)", ok, outcome, saved)
		}
	})
}
