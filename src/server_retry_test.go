package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The Retry tab renders /api/retry-queue; the backoff math stays server-side
// (retry.go) so the UI can never disagree with the sweep about what is due.

func queueItems(t *testing.T, s *server) []retryQueueItem {
	t.Helper()
	w := httptest.NewRecorder()
	s.routes().ServeHTTP(w, httptest.NewRequest("GET", "/api/retry-queue", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("GET /api/retry-queue = %d", w.Code)
	}
	var body struct {
		Items []retryQueueItem `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return body.Items
}

func seedQueueFile(t *testing.T, s *server, mediaID int64, path string, hasSub bool, attempts int, last time.Time) int64 {
	t.Helper()
	insertTestFile(t, s, mediaID, path, hasSub)
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM files WHERE path=?`, path).Scan(&id); err != nil {
		t.Fatalf("select file %q: %v", path, err)
	}
	s.db.Exec(`UPDATE files SET sub_attempts=?, sub_last_attempt=?, sub_last_outcome='error' WHERE id=?`,
		attempts, last.UTC().Format(time.RFC3339), id)
	return id
}

func TestRetryQueueEndpointEmpty(t *testing.T) {
	if items := queueItems(t, newTestServer(t)); items == nil || len(items) != 0 {
		t.Fatalf("empty queue must be a JSON array, got %#v", items)
	}
}

func TestRetryQueueEndpoint(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Peppa Pig", "series")
	now := time.Now()

	due := seedQueueFile(t, s, mid, "/media/Peppa Pig S04E28.mkv", false, 1, now.Add(-25*time.Hour))
	fresh := seedQueueFile(t, s, mid, "/media/Peppa Pig S04E29.mkv", false, 1, now.Add(-time.Hour))
	terminal := seedQueueFile(t, s, mid, "/media/Peppa Pig S04E30.mkv", false, 6, now.Add(-48*time.Hour))
	seedQueueFile(t, s, mid, "/media/Peppa Pig S04E31.mkv", true, 1, now.Add(-48*time.Hour))
	seedQueueFile(t, s, mid, "/media/Peppa Pig corrupt.mkv", false, 1, time.Unix(0, 0))
	s.db.Exec(`UPDATE files SET sub_last_attempt='garbage' WHERE path LIKE '%corrupt%'`)

	items := queueItems(t, s)
	if len(items) != 3 {
		t.Fatalf("items = %d (%v), want 3 (due+fresh+terminal; has-subtitle and corrupt excluded)", len(items), items)
	}
	if items[0].ID != due || items[1].ID != fresh || items[2].ID != terminal {
		t.Fatalf("order = [%d %d %d], want due, fresh, terminal-last", items[0].ID, items[1].ID, items[2].ID)
	}
	if !items[0].Due || items[1].Due {
		t.Fatalf("due flags = [%v %v], want [true false]", items[0].Due, items[1].Due)
	}
	if !items[2].Terminal || items[2].NextDue != nil {
		t.Fatalf("terminal item = %+v, want terminal with null next_due", items[2])
	}
	if items[0].NextDue == nil || !strings.HasSuffix(*items[0].NextDue, "Z") {
		t.Fatalf("next_due = %v, want RFC3339 Zulu", items[0].NextDue)
	}
	if _, err := time.Parse(time.RFC3339, *items[0].NextDue); err != nil {
		t.Fatalf("next_due %q: %v", *items[0].NextDue, err)
	}
	if items[0].MediaName != "Peppa Pig" || items[0].File != "Peppa Pig S04E28.mkv" {
		t.Fatalf("item0 = %+v, want media/file names", items[0])
	}
}

func TestRearmFile(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Peppa Pig", "series")
	two := seedQueueFile(t, s, mid, "/media/Peppa Pig S04E28.mkv", false, 2, time.Now().Add(-48*time.Hour))
	six := seedQueueFile(t, s, mid, "/media/Peppa Pig S04E29.mkv", false, 6, time.Now().Add(-48*time.Hour))
	hassub := seedQueueFile(t, s, mid, "/media/Peppa Pig S04E30.mkv", true, 1, time.Now().Add(-48*time.Hour))
	freshlyFailed := seedQueueFile(t, s, mid, "/media/Peppa Pig S04E31.mkv", false, 8, time.Now())
	// A never-attempted row must be due without inventing a first attempt.
	insertTestFile(t, s, mid, "/media/Peppa Pig S04E32.mkv", false)
	var never int64
	if err := s.db.QueryRow(`SELECT id FROM files WHERE path=?`, "/media/Peppa Pig S04E32.mkv").Scan(&never); err != nil {
		t.Fatalf("select never-attempted file: %v", err)
	}

	rearm := func(id int64) int {
		w := httptest.NewRecorder()
		s.routes().ServeHTTP(w, httptest.NewRequest("POST", "/api/files/"+strconv.FormatInt(id, 10)+"/rearm", nil))
		return w.Code
	}
	if _, err := s.db.Exec(`UPDATE files SET sub_deferrals=3 WHERE id=?`, two); err != nil {
		t.Fatalf("seed deferrals: %v", err)
	}
	_, lastBefore, _, _ := fileRow(t, s.db, two)
	before := time.Now()

	if code := rearm(two); code != http.StatusOK {
		t.Fatalf("rearm(attempts=2) = %d, want 200", code)
	}
	attempts, last, outcome, retryAt := fileRow(t, s.db, two)
	if attempts != 2 || outcome != "" {
		t.Fatalf("after rearm = (%d, %q), want (2, '') — no increment", attempts, outcome)
	}
	if last != lastBefore {
		t.Fatalf("rearm invented a last_attempt: %q, want the untouched %q", last, lastBefore)
	}
	if n := fileDeferrals(t, s.db, two); n != 0 {
		t.Fatalf("sub_deferrals after rearm = %d, want 0 — a re-armed file gets a fresh run of deferrals", n)
	}
	assertRearmedAt(t, retryAt, before)

	if code := rearm(six); code != http.StatusOK {
		t.Fatalf("rearm(terminal) = %d, want 200", code)
	}
	attempts, _, _, retryAt = fileRow(t, s.db, six)
	if attempts != 5 {
		t.Fatalf("terminal rearm attempts = %d, want 5 (one more chance, capped)", attempts)
	}
	assertRearmedAt(t, retryAt, before)

	if code := rearm(never); code != http.StatusOK {
		t.Fatalf("rearm(never-attempted) = %d, want 200", code)
	}
	attempts, last, outcome, retryAt = fileRow(t, s.db, never)
	if attempts != 0 || last != "" || outcome != "" {
		t.Fatalf("never-attempted rearm = (%d, %q, %q), want (0, '', '')", attempts, last, outcome)
	}
	assertRearmedAt(t, retryAt, before)

	if code := rearm(hassub); code != http.StatusConflict {
		t.Fatalf("rearm(has_subtitle) = %d, want 409", code)
	}
	if code := rearm(999999); code != http.StatusNotFound {
		t.Fatalf("rearm(unknown) = %d, want 404", code)
	}

	// Simulate a competing fetch winning at write time. SQLite skips the
	// stale write without returning an error, just as a lost update would.
	if _, err := s.db.Exec(`CREATE TRIGGER subtitle_arrives BEFORE UPDATE OF sub_attempts ON files
		BEGIN
			UPDATE files SET has_subtitle=1 WHERE id=OLD.id;
			SELECT RAISE(IGNORE);
		END`); err != nil {
		t.Fatal(err)
	}
	if code := rearm(freshlyFailed); code != http.StatusConflict {
		t.Fatalf("rearm after subtitle arrives = %d, want 409", code)
	}
	if n, _, outcome, retryAt := fileRow(t, s.db, freshlyFailed); n != 8 || outcome != "error" || retryAt != "" {
		t.Fatalf("lost re-arm changed retry state to (%d, %q, %q)", n, outcome, retryAt)
	}

	// The re-armed files show due at the next sweep and never as deferred:
	// an explicit re-arm clears the outcome, so the deferred flag stays false.
	queued := map[int64]bool{two: true, six: true, never: true}
	for _, it := range queueItems(t, s) {
		if queued[it.ID] && it.Due && !it.Deferred {
			delete(queued, it.ID)
		}
	}
	if len(queued) != 0 {
		t.Fatalf("rearmed files missing or not due: %v", queued)
	}
}

// assertRearmedAt checks the re-arm scheduled the next check right now via the
// override — no invented past timestamp, no attempt increment.
func assertRearmedAt(t *testing.T, retryAt string, before time.Time) {
	t.Helper()
	ts, err := time.Parse(time.RFC3339, retryAt)
	if err != nil {
		t.Fatalf("sub_retry_at %q: %v", retryAt, err)
	}
	if ts.Before(before.Add(-time.Minute)) || ts.After(time.Now().Add(time.Minute)) {
		t.Fatalf("sub_retry_at = %s, want ~now (scheduled via the override)", ts)
	}
}

func TestRetryQueueDeferredAndRearm(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Peppa Pig", "series")
	now := time.Now()
	past := now.Add(-time.Hour).UTC().Format(time.RFC3339)

	seed := func(name string, hasSub bool, attempts int, last, outcome, retryAt string) int64 {
		path := "/media/Peppa Pig/" + name
		insertTestFile(t, s, mid, path, hasSub)
		var id int64
		if err := s.db.QueryRow(`SELECT id FROM files WHERE path=?`, path).Scan(&id); err != nil {
			t.Fatalf("select %q: %v", name, err)
		}
		if _, err := s.db.Exec(`UPDATE files SET sub_attempts=?, sub_last_attempt=?, sub_last_outcome=?, sub_retry_at=? WHERE id=?`,
			attempts, last, outcome, retryAt, id); err != nil {
			t.Fatalf("seed %q: %v", name, err)
		}
		return id
	}
	deferredID := seed("Deferred S01E01.mkv", false, 0, "", "error", past)
	rearmedID := seed("Rearmed S01E01.mkv", false, 2, now.Add(-48*time.Hour).UTC().Format(time.RFC3339), "", past)
	freshID := seed("Fresh S01E01.mkv", false, 1, now.Add(-time.Hour).UTC().Format(time.RFC3339), "error", "")

	items := queueItems(t, s)
	if len(items) != 3 {
		t.Fatalf("items = %d, want 3 (deferred at 0 attempts + re-armed + fresh)", len(items))
	}
	byID := map[int64]retryQueueItem{}
	for _, it := range items {
		byID[it.ID] = it
	}

	d := byID[deferredID]
	if !d.Deferred || !d.Due || d.Attempts != 0 || d.NextDue == nil || *d.NextDue != past {
		t.Fatalf("deferred item = %+v, want deferred+due at %q with 0 attempts", d, past)
	}
	r := byID[rearmedID]
	if r.Deferred || !r.Due || r.Outcome != "" || r.NextDue == nil || *r.NextDue != past {
		t.Fatalf("re-armed item = %+v, want due via the override (not the 24h backoff), not deferred, outcome cleared", r)
	}
	f := byID[freshID]
	if f.Deferred || f.Due || f.NextDue == nil || *f.NextDue != now.Add(-time.Hour).Add(24*time.Hour).UTC().Format(time.RFC3339) {
		t.Fatalf("fresh item = %+v, want backoff schedule, not due, not deferred", f)
	}
}
