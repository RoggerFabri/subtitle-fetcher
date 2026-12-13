package main

import (
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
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

func TestFailedFetchRecordsAttempt(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Peppa Pig (2004)", "series")
	vid := "/media/Peppa Pig/Peppa Pig S04E28.mkv"
	insertTestFile(t, s, mid, vid, false)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "k")

	var mode int32 // 500 at first, then 200-empty
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if atomic.LoadInt32(&mode) == 0 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"status":true,"results":[]}`)
	}))
	defer srv.Close()
	// Pre-seeded cache instance (Task 3): the cooldown lives on it across runs.
	s.subdlProv = &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}

	fid := onlyFileID(t, s)
	media := apiMedia{ID: mid, Name: "Peppa Pig", Type: "series", ImdbID: "0426769"}

	s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: vid, HasSubtitle: false}}, media, newActivityRun("manual"))

	attempts, last, outcome := fileRow(t, s.db, fid)
	if attempts != 1 {
		t.Fatalf("sub_attempts = %d, want 1", attempts)
	}
	if outcome != "error" {
		t.Fatalf("sub_last_outcome = %q, want error", outcome)
	}
	ts, err := time.Parse(time.RFC3339, last)
	if err != nil || !strings.HasSuffix(last, "Z") {
		t.Fatalf("sub_last_attempt = %q (parse err %v), want RFC3339 UTC (Z)", last, err)
	}
	if ts.Location() != time.UTC {
		t.Fatalf("sub_last_attempt parsed as %v, want UTC", ts.Location())
	}

	s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: vid, HasSubtitle: false}}, media, newActivityRun("manual"))
	if attempts, _, _ = fileRow(t, s.db, fid); attempts != 2 {
		t.Fatalf("sub_attempts after second failure = %d, want 2", attempts)
	}

	atomic.StoreInt32(&mode, 1)
	s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: vid, HasSubtitle: false}}, media, newActivityRun("manual"))
	attempts, _, outcome = fileRow(t, s.db, fid)
	if attempts != 3 || outcome != "none" {
		t.Fatalf("after 200-empty: attempts=%d outcome=%q, want 3/none", attempts, outcome)
	}
}

func TestRetryBackoff(t *testing.T) {
	cases := []struct {
		attempts int
		want     time.Duration
		ok       bool
	}{
		{0, 0, false},
		{1, 24 * time.Hour, true},
		{2, 72 * time.Hour, true},
		{3, 168 * time.Hour, true},
		{4, 336 * time.Hour, true},
		{5, 720 * time.Hour, true},
		{6, 0, false},
		{7, 0, false},
	}
	for _, c := range cases {
		d, ok := retryBackoff(c.attempts)
		if d != c.want || ok != c.ok {
			t.Errorf("retryBackoff(%d) = (%v, %v), want (%v, %v)", c.attempts, d, ok, c.want, c.ok)
		}
	}
}

func TestRetryDue(t *testing.T) {
	now := time.Now()
	if !retryDue(now.Add(-25*time.Hour), 1, now) {
		t.Error("25h after a 1st failure must be due")
	}
	if retryDue(now.Add(-23*time.Hour), 1, now) {
		t.Error("23h after a 1st failure must not be due")
	}
	if retryDue(now.Add(-48*time.Hour), 6, now) {
		t.Error("attempt 6 is terminal, never due")
	}
	if retryDue(now.Add(-48*time.Hour), 0, now) {
		t.Error("attempt 0 was never fetched, never due")
	}
}

func TestSweepRetryableEligibility(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "k")

	// Count only requests attributable to the due row's media: subdl queries
	// per file in several variants, so total hits are not the eligibility signal.
	var hits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.RawQuery, "Peppa") {
			atomic.AddInt32(&hits, 1)
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"status":true,"results":[]}`)
	}))
	defer srv.Close()
	s.subdlProv = &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}

	now := time.Now()
	// due / fresh / dormant / has-subtitle rows, one per media.
	rows := []struct {
		name, media string
		age         time.Duration
		attempts    int
		hasSub      bool
	}{
		{"Peppa Pig S04E28.mkv", "Peppa Pig", 48 * time.Hour, 1, false},
		{"Chappie S01E01.mkv", "Fresh Show", time.Hour, 1, false},
		{"Dormant S01E01.mkv", "Dormant Show", 48 * time.Hour, 6, false},
		{"Hassub S01E01.mkv", "Has Sub Show", 48 * time.Hour, 1, true},
	}
	var ids []int64
	for i, r := range rows {
		mid := insertTestMedia(t, s, r.media, "series")
		s.db.Exec(`UPDATE media SET imdb_id=? WHERE id=?`, "tt000000"+string(rune('0'+i)), mid)
		insertTestFile(t, s, mid, "/media/"+r.media, r.hasSub)
		id := onlyFileIDFor(t, s, mid)
		ids = append(ids, id)
		s.db.Exec(`UPDATE files SET sub_attempts=?, sub_last_attempt=?, sub_last_outcome='error' WHERE id=?`,
			r.attempts, now.Add(-r.age).UTC().Format(time.RFC3339), id)
	}

	s.sweepRetryable(now)

	if got := atomic.LoadInt32(&hits); got != 1 {
		t.Fatalf("HTTP hits = %d, want 1 (only the due row)", got)
	}
	attempts, _, outcome := fileRow(t, s.db, ids[0])
	if attempts != 2 || outcome != "none" {
		t.Fatalf("due row after sweep = (%d, %q), want (2, none)", attempts, outcome)
	}
	for i := 1; i < len(ids); i++ {
		a, last, _ := fileRow(t, s.db, ids[i])
		if a != rows[i].attempts || last != now.Add(-rows[i].age).UTC().Format(time.RFC3339) {
			t.Fatalf("row %d touched: attempts=%d last=%q", i, a, last)
		}
	}

	s.sweepRetryable(now.Add(time.Minute))
	if got := atomic.LoadInt32(&hits); got != 1 {
		t.Fatalf("HTTP hits after immediate second sweep = %d, want 1 (backoff)", got)
	}
}

func onlyFileIDFor(t *testing.T, s *server, mediaID int64) int64 {
	t.Helper()
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM files WHERE media_id=?`, mediaID).Scan(&id); err != nil {
		t.Fatalf("select file id for media %d: %v", mediaID, err)
	}
	return id
}
