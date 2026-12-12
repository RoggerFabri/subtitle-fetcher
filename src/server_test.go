package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// newTestServer creates a minimal server backed by a fresh in-memory DB.
func newTestServer(t *testing.T) *server {
	t.Helper()
	db := newTestDB(t)
	s := &server{db: db, listeners: make(map[chan bool]bool)}
	ctx, cancel := context.WithCancel(context.Background())
	s.ctx = ctx
	s.cancel = cancel
	s.workers.Store(2)
	t.Cleanup(cancel)
	return s
}

func insertTestMedia(t *testing.T, s *server, name, typ string) int64 {
	t.Helper()
	id, err := upsertMedia(s.db, "/media/"+name, name, typ)
	if err != nil {
		t.Fatalf("upsertMedia: %v", err)
	}
	return id
}

func insertTestFile(t *testing.T, s *server, mediaID int64, path string, hasSub bool) {
	t.Helper()
	subName := ""
	if hasSub {
		subName = "sub.srt"
	}
	if err := upsertFile(s.db, mediaID, path, nil, nil, hasSub, subName); err != nil {
		t.Fatalf("upsertFile: %v", err)
	}
}

// ── /api/report ───────────────────────────────────────────────────────────────

func TestHandleReport_ReturnsSummariesOnly(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Inception (2010)", "movie")
	insertTestFile(t, s, mid, "/media/Inception (2010)/Inception.mkv", true)
	insertTestFile(t, s, mid, "/media/Inception (2010)/Extras.mkv", false)

	req := httptest.NewRequest("GET", "/api/report", nil)
	w := httptest.NewRecorder()
	s.handleReport(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", w.Code)
	}

	var result []apiMedia
	if err := json.NewDecoder(w.Body).Decode(&result); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(result) != 1 {
		t.Fatalf("want 1 media item, got %d", len(result))
	}

	m := result[0]
	if m.TotalCount != 2 {
		t.Errorf("want total_count=2, got %d", m.TotalCount)
	}
	if m.SubtitlesCount != 1 {
		t.Errorf("want subtitles_count=1, got %d", m.SubtitlesCount)
	}
	if len(m.Files) != 0 {
		t.Errorf("report should not include file details, got %d files", len(m.Files))
	}
}

func TestHandleReport_Empty(t *testing.T) {
	s := newTestServer(t)

	req := httptest.NewRequest("GET", "/api/report", nil)
	w := httptest.NewRecorder()
	s.handleReport(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", w.Code)
	}
	var result []apiMedia
	json.NewDecoder(w.Body).Decode(&result)
	if len(result) != 0 {
		t.Errorf("want empty slice, got %d items", len(result))
	}
}

// ── /api/media/{id}/files ─────────────────────────────────────────────────────

func TestHandleMediaFiles_ReturnsFiles(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Breaking Bad (2008)", "series")
	insertTestFile(t, s, mid, "/media/Breaking Bad (2008)/S01E01.mkv", true)
	insertTestFile(t, s, mid, "/media/Breaking Bad (2008)/S01E02.mkv", false)

	req := httptest.NewRequest("GET", "/api/media/1/files", nil)
	req.SetPathValue("id", itoa(mid))
	w := httptest.NewRecorder()
	s.handleMediaFiles(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", w.Code)
	}

	var files []apiFile
	if err := json.NewDecoder(w.Body).Decode(&files); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(files) != 2 {
		t.Fatalf("want 2 files, got %d", len(files))
	}
	if !files[0].HasSubtitle {
		t.Errorf("first file should have subtitle")
	}
	if files[1].HasSubtitle {
		t.Errorf("second file should not have subtitle")
	}
}

func TestHandleMediaFiles_UnknownID_ReturnsEmpty(t *testing.T) {
	s := newTestServer(t)

	req := httptest.NewRequest("GET", "/api/media/999/files", nil)
	req.SetPathValue("id", "999")
	w := httptest.NewRecorder()
	s.handleMediaFiles(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", w.Code)
	}
	var files []apiFile
	json.NewDecoder(w.Body).Decode(&files)
	if len(files) != 0 {
		t.Errorf("want empty slice for unknown id, got %d", len(files))
	}
}

func TestHandleMediaFiles_InvalidID_Returns400(t *testing.T) {
	s := newTestServer(t)

	req := httptest.NewRequest("GET", "/api/media/abc/files", nil)
	req.SetPathValue("id", "abc")
	w := httptest.NewRecorder()
	s.handleMediaFiles(w, req)

	if w.Code != http.StatusBadRequest {
		t.Errorf("want 400, got %d", w.Code)
	}
}

func TestHandleReport_CountsMatchFiles(t *testing.T) {
	s := newTestServer(t)
	// Two media items: one complete, one partial.
	m1 := insertTestMedia(t, s, "Movie A (2020)", "movie")
	insertTestFile(t, s, m1, "/media/Movie A (2020)/a.mkv", true)

	m2 := insertTestMedia(t, s, "Movie B (2021)", "movie")
	insertTestFile(t, s, m2, "/media/Movie B (2021)/b1.mkv", true)
	insertTestFile(t, s, m2, "/media/Movie B (2021)/b2.mkv", false)

	req := httptest.NewRequest("GET", "/api/report", nil)
	w := httptest.NewRecorder()
	s.handleReport(w, req)

	var result []apiMedia
	json.NewDecoder(w.Body).Decode(&result)
	if len(result) != 2 {
		t.Fatalf("want 2 items, got %d", len(result))
	}
	byName := map[string]apiMedia{}
	for _, m := range result {
		byName[m.Name] = m
	}
	if a := byName["Movie A (2020)"]; a.TotalCount != 1 || a.SubtitlesCount != 1 {
		t.Errorf("Movie A: want 1/1, got %d/%d", a.SubtitlesCount, a.TotalCount)
	}
	if b := byName["Movie B (2021)"]; b.TotalCount != 2 || b.SubtitlesCount != 1 {
		t.Errorf("Movie B: want 1/2, got %d/%d", b.SubtitlesCount, b.TotalCount)
	}
}

// ── /api/media/{id}/art?list=1 ───────────────────────────────────────────────

func seedArtMedia(t *testing.T, s *server, dir, name string) int64 {
	t.Helper()
	id, err := upsertMedia(s.db, dir, name, "movie")
	if err != nil {
		t.Fatalf("upsertMedia: %v", err)
	}
	return id
}

func TestHandleMediaArt_ListReturnsItems(t *testing.T) {
	s := newTestServer(t)
	dir := t.TempDir()
	for _, f := range []string{"poster.jpg", "fanart.jpg", "notes.txt"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mid := seedArtMedia(t, s, dir, "Movie A (2020)")

	req := httptest.NewRequest("GET", "/api/media/"+itoa(mid)+"/art?list=1", nil)
	req.SetPathValue("id", itoa(mid))
	w := httptest.NewRecorder()
	s.handleMediaArt(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", w.Code)
	}
	var resp struct {
		Items []artItem `json:"items"`
	}
	if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(resp.Items) != 2 {
		t.Fatalf("want 2 items, got %d", len(resp.Items))
	}
	// poster-first ordering, labels from artLabelAndRank
	if resp.Items[0].Name != "poster.jpg" || resp.Items[0].Label != "Poster" {
		t.Errorf("first item: want poster.jpg/Poster, got %s/%s", resp.Items[0].Name, resp.Items[0].Label)
	}
	if resp.Items[1].Name != "fanart.jpg" || resp.Items[1].Label != "Backdrop" {
		t.Errorf("second item: want fanart.jpg/Backdrop, got %s/%s", resp.Items[1].Name, resp.Items[1].Label)
	}
}

func TestHandleMediaArt_ListUnknownID_Returns404(t *testing.T) {
	s := newTestServer(t)

	req := httptest.NewRequest("GET", "/api/media/999/art?list=1", nil)
	req.SetPathValue("id", "999")
	w := httptest.NewRecorder()
	s.handleMediaArt(w, req)

	if w.Code != http.StatusNotFound {
		t.Fatalf("want 404, got %d", w.Code)
	}
}

func TestHandleMediaArt_ListEmptyFolder_ReturnsEmptyArray(t *testing.T) {
	s := newTestServer(t)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	mid := seedArtMedia(t, s, dir, "Movie B (2021)")

	req := httptest.NewRequest("GET", "/api/media/"+itoa(mid)+"/art?list=1", nil)
	req.SetPathValue("id", itoa(mid))
	w := httptest.NewRecorder()
	s.handleMediaArt(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", w.Code)
	}
	if !strings.Contains(w.Body.String(), `"items":[]`) {
		t.Errorf("want empty JSON array, got body %q", w.Body.String())
	}
}

// ── season-subfolder art ─────────────────────────────────────────────────────

// seriesArtFixture builds a series folder with top-level and season art:
// poster.jpg at the root, one seasonNN-poster.jpg per "Season NN" folder
// (including a no-space "Season3" and a bare poster.jpg under "Season 04"),
// plus decoys that must stay out — a second-level image, a non-season
// subfolder, and a non-image file. Also writes outside.jpg one level above
// the folder, to prove escapes are not served.
func seriesArtFixture(t *testing.T, s *server) int64 {
	t.Helper()
	dir := t.TempDir()
	files := map[string]string{
		"poster.jpg":                    "top",
		"Season 01/season01-poster.jpg": "s1",
		"Season 02/season02-poster.jpg": "s2",
		"Season3/season03-poster.jpg":   "s3",
		"Season 04/poster.jpg":          "s4",
		"Season 01/discs/banner.jpg":    "deep",
		"Extras/banner.jpg":             "extras",
		"notes.txt":                     "x",
	}
	for rel, body := range files {
		p := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "..", "outside.jpg"), []byte("outside"), 0o644); err != nil {
		t.Fatal(err)
	}
	id, err := upsertMedia(s.db, dir, "Broken Watch (2021)", "series")
	if err != nil {
		t.Fatalf("upsertMedia: %v", err)
	}
	return id
}

func TestHandleMediaArt_ListIncludesSeasonPosters(t *testing.T) {
	s := newTestServer(t)
	mid := seriesArtFixture(t, s)

	req := httptest.NewRequest("GET", "/api/media/"+itoa(mid)+"/art?list=1", nil)
	req.SetPathValue("id", itoa(mid))
	w := httptest.NewRecorder()
	s.handleMediaArt(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", w.Code)
	}
	var resp struct {
		Items []artItem `json:"items"`
	}
	if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// Top-level first, then seasons by number; decoys excluded.
	want := []artItem{
		{"poster.jpg", "Poster"},
		{"Season 01/season01-poster.jpg", "Season 1 Poster"},
		{"Season 02/season02-poster.jpg", "Season 2 Poster"},
		{"Season3/season03-poster.jpg", "Season 3 Poster"},
		{"Season 04/poster.jpg", "Season 4 Poster"},
	}
	if len(resp.Items) != len(want) {
		t.Fatalf("want %d items, got %d: %+v", len(want), len(resp.Items), resp.Items)
	}
	for i, wi := range want {
		if resp.Items[i] != wi {
			t.Errorf("item %d: want %+v, got %+v", i, wi, resp.Items[i])
		}
	}
}

func TestHandleMediaArt_ServesSeasonImage(t *testing.T) {
	s := newTestServer(t)
	mid := seriesArtFixture(t, s)

	for name, want := range map[string]string{
		"Season 01/season01-poster.jpg": "s1",
		"Season 04/poster.jpg":          "s4",
		"poster.jpg":                    "top",
	} {
		req := httptest.NewRequest("GET", "/api/media/"+itoa(mid)+"/art?name="+url.QueryEscape(name), nil)
		req.SetPathValue("id", itoa(mid))
		w := httptest.NewRecorder()
		s.handleMediaArt(w, req)
		if w.Code != http.StatusOK {
			t.Errorf("%s: want 200, got %d", name, w.Code)
			continue
		}
		if w.Body.String() != want {
			t.Errorf("%s: want body %q, got %q", name, want, w.Body.String())
		}
	}
}

func TestHandleMediaArt_EscapeReturns404(t *testing.T) {
	s := newTestServer(t)
	mid := seriesArtFixture(t, s)

	for _, name := range []string{"../outside.jpg", "Season 01/../../outside.jpg"} {
		req := httptest.NewRequest("GET", "/api/media/"+itoa(mid)+"/art?name="+url.QueryEscape(name), nil)
		req.SetPathValue("id", itoa(mid))
		w := httptest.NewRecorder()
		s.handleMediaArt(w, req)
		if w.Code != http.StatusNotFound {
			t.Errorf("%s: want 404, got %d", name, w.Code)
		}
		if strings.Contains(w.Body.String(), "outside") {
			t.Errorf("%s: escape must not serve file bytes, got %q", name, w.Body.String())
		}
	}
	// Absolute paths are rejected as bad names before any filesystem touch.
	req := httptest.NewRequest("GET", "/api/media/"+itoa(mid)+"/art?name="+url.QueryEscape("/etc/passwd.jpg"), nil)
	req.SetPathValue("id", itoa(mid))
	w := httptest.NewRecorder()
	s.handleMediaArt(w, req)
	if w.Code != http.StatusBadRequest {
		t.Errorf("absolute name: want 400, got %d", w.Code)
	}
}

// itoa is a small helper to avoid importing strconv in tests.
func itoa(n int64) string {
	return strconv.FormatInt(n, 10)
}
