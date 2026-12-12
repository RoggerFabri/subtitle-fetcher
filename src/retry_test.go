package main

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// The retry queue (docs/superpowers/specs/2026-12-12-retry-queue-design.md):
// per-file attempt state lives on `files`, and a manual delete re-arms it so a
// removed subtitle is never auto-refetched.

func fileRow(t *testing.T, db *sql.DB, id int64) (attempts int, last, outcome string) {
	t.Helper()
	err := db.QueryRow(`SELECT sub_attempts, sub_last_attempt, sub_last_outcome FROM files WHERE id=?`, id).
		Scan(&attempts, &last, &outcome)
	if err != nil {
		t.Fatalf("select attempt columns: %v", err)
	}
	return
}

func onlyFileID(t *testing.T, s *server) int64 {
	t.Helper()
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM files`).Scan(&id); err != nil {
		t.Fatalf("select file id: %v", err)
	}
	return id
}

func TestFilesAttemptColumns(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Peppa Pig", "series")
	insertTestFile(t, s, mid, "/media/Peppa Pig/Peppa Pig S04E28.mkv", false)

	rows, err := s.db.Query(`PRAGMA table_info(files)`)
	if err != nil {
		t.Fatalf("pragma: %v", err)
	}
	defer rows.Close()
	found := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull int
		var dflt any
		var pk int
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err == nil {
			found[name] = true
		}
	}
	for _, col := range []string{"sub_attempts", "sub_last_attempt", "sub_last_outcome"} {
		if !found[col] {
			t.Fatalf("files table is missing column %s", col)
		}
	}

	attempts, last, outcome := fileRow(t, s.db, onlyFileID(t, s))
	if attempts != 0 || last != "" || outcome != "" {
		t.Fatalf("fresh file defaults = (%d, %q, %q), want (0, '', '')", attempts, last, outcome)
	}
}

func TestDeleteSubtitleRearms(t *testing.T) {
	s := newTestServer(t)
	dir := t.TempDir()
	video := filepath.Join(dir, "Peppa Pig S04E28.mkv")
	sidecar := filepath.Join(dir, "Peppa Pig S04E28.srt")
	if err := os.WriteFile(sidecar, []byte("1\n00:00:01,000 --> 00:00:02,000\nhi\n"), 0o644); err != nil {
		t.Fatalf("write sidecar: %v", err)
	}
	mid := insertTestMedia(t, s, "Peppa Pig", "series")
	insertTestFile(t, s, mid, video, true)
	id := onlyFileID(t, s)
	if _, err := s.db.Exec(`UPDATE files SET sub_attempts=1, sub_last_attempt='2026-12-01T00:00:00Z', sub_last_outcome='none' WHERE id=?`, id); err != nil {
		t.Fatalf("seed attempt columns: %v", err)
	}

	req := httptest.NewRequest("DELETE", "/api/subtitle/"+strconv.FormatInt(id, 10), nil)
	req.SetPathValue("id", strconv.FormatInt(id, 10))
	w := httptest.NewRecorder()
	s.handleDeleteSubtitle(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("delete status = %d body=%s", w.Code, w.Body.String())
	}

	if _, err := os.Stat(sidecar); !os.IsNotExist(err) {
		t.Fatalf("sidecar still on disk: %v", err)
	}
	attempts, last, outcome := fileRow(t, s.db, id)
	if attempts != 0 || last != "" || outcome != "" {
		t.Fatalf("after delete = (%d, %q, %q), want (0, '', '') — a deleted subtitle must never auto-refetch", attempts, last, outcome)
	}
	var hasSub int
	if err := s.db.QueryRow(`SELECT has_subtitle FROM files WHERE id=?`, id).Scan(&hasSub); err != nil || hasSub != 0 {
		t.Fatalf("has_subtitle after delete = %v (err %v), want 0", hasSub, err)
	}
}
