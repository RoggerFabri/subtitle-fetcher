package main

import (
	"maps"
	"os"
	"path/filepath"
	"testing"
)

func TestInferEpisodeStems(t *testing.T) {
	tests := []struct {
		name   string
		season int
		stems  []string
		want   map[string]string
	}{
		{"numbers a run next to explicit episodes", 1,
			[]string{"Ergo Proxy S01E01 Awakening", "[Judas] Ergo Proxy - 03", "[Judas] Ergo Proxy - 04"},
			map[string]string{"[Judas] Ergo Proxy - 03": "S01E03", "[Judas] Ergo Proxy - 04": "S01E04"}},
		{"keeps the title and drops the release version", 1,
			[]string{"Show - 03v2 - Hiccups [1080p]", "Show - 04 - House Rules [1080p]"},
			map[string]string{"Show - 03v2 - Hiccups [1080p]": "S01E03 - Hiccups [1080p]", "Show - 04 - House Rules [1080p]": "S01E04 - House Rules [1080p]"}},
		{"a number in the show name is not the episode", 1,
			[]string{"The 100 - 03", "The 100 - 04"},
			map[string]string{"The 100 - 03": "S01E03", "The 100 - 04": "S01E04"}},
		{"bare file names, crossing into three digits", 1,
			[]string{"99", "100"}, map[string]string{"99": "S01E99", "100": "S01E100"}},
		{"years, resolutions and codecs are not episodes", 1,
			[]string{"Show 2019 1080p x265 10bit", "Show 2020 1080p x265 10bit"}, nil},
		{"one file alone proves nothing", 1, []string{"Show - 03"}, nil},
		{"two files with the same number stay unnumbered", 1,
			[]string{"Show - 03 [720p]", "Show - 03 [1080p]", "Show - 04"},
			map[string]string{"Show - 04": "S01E04"}},
		{"extras numbered like real episodes stay unnumbered", 1,
			[]string{"Show S01E01", "Show S01E02", "Featurette 1", "Featurette 2"}, nil},
		{"two runs claiming the same numbers stay unnumbered", 1,
			[]string{"Show - 01", "Show - 02", "Featurette 1", "Featurette 2"}, nil},
		{"episode zero is a special", 1,
			[]string{"Show - 00", "Show - 01"}, map[string]string{"Show - 01": "S01E01"}},
		{"later seasons may count on from the previous one", 2, []string{"Show - 27", "Show - 28"}, nil},
		{"specials", 0, []string{"Special 1", "Special 2"}, nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := inferEpisodeStems(tc.season, tc.stems); !maps.Equal(got, tc.want) {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

// The scanner's stored number and the one providers search with must agree.
func TestEpisodeStemAgreesWithScanner(t *testing.T) {
	show := filepath.Join(t.TempDir(), "Show")
	for _, dir := range []string{"Season 1", "Season 2", "Specials"} {
		if err := os.MkdirAll(filepath.Join(show, dir), 0o755); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"[Judas] Show - 03.mkv", "[Judas] Show - 04.mkv", "[Judas] Show - 05.srt"} {
			if err := os.WriteFile(filepath.Join(show, dir, name), nil, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	files, _, _, err := scanSeriesFS(show, "")
	if err != nil || len(files) != 6 {
		t.Fatalf("scan = %d files, %v", len(files), err)
	}
	for _, f := range files {
		_, episode, ok := parseSeasonEpisode(episodeStem(f.path))
		if ok != (f.episode != nil) || ok && episode != *f.episode {
			t.Errorf("%s: providers use (%d, %v), scanner stored %v", f.path, episode, ok, f.episode)
		}
		if want := filepath.Base(filepath.Dir(f.path)) == "Season 1"; ok != want {
			t.Errorf("%s: numbered = %v, want %v", f.path, ok, want)
		}
	}
}
