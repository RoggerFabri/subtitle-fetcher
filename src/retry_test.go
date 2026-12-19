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
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// The retry queue (docs/superpowers/specs/2026-12-12-retry-queue-design.md):
// per-file attempt state lives on `files`, and a manual delete re-arms it so a
// removed subtitle is never auto-refetched.

func fileRow(t *testing.T, db *sql.DB, id int64) (attempts int, last, outcome, retryAt string) {
	t.Helper()
	err := db.QueryRow(`SELECT sub_attempts, sub_last_attempt, sub_last_outcome, sub_retry_at FROM files WHERE id=?`, id).
		Scan(&attempts, &last, &outcome, &retryAt)
	if err != nil {
		t.Fatalf("select attempt columns: %v", err)
	}
	return
}

func fileDeferrals(t *testing.T, db *sql.DB, id int64) int {
	t.Helper()
	var n int
	if err := db.QueryRow(`SELECT sub_deferrals FROM files WHERE id=?`, id).Scan(&n); err != nil {
		t.Fatalf("select sub_deferrals: %v", err)
	}
	return n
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
	for _, col := range []string{"sub_attempts", "sub_last_attempt", "sub_last_outcome", "sub_retry_at"} {
		if !found[col] {
			t.Fatalf("files table is missing column %s", col)
		}
	}

	attempts, last, outcome, retryAt := fileRow(t, s.db, onlyFileID(t, s))
	if attempts != 0 || last != "" || outcome != "" || retryAt != "" {
		t.Fatalf("fresh file defaults = (%d, %q, %q, %q), want (0, '', '', '')", attempts, last, outcome, retryAt)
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
	if _, err := s.db.Exec(`UPDATE files SET sub_attempts=1, sub_last_attempt='2026-12-01T00:00:00Z', sub_last_outcome='none', sub_deferrals=3 WHERE id=?`, id); err != nil {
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
	attempts, last, outcome, retryAt := fileRow(t, s.db, id)
	if attempts != 0 || last != "" || outcome != "" || retryAt != "" {
		t.Fatalf("after delete = (%d, %q, %q, %q), want (0, '', '', '') — a deleted subtitle must never auto-refetch, override included", attempts, last, outcome, retryAt)
	}
	if n := fileDeferrals(t, s.db, id); n != 0 {
		t.Fatalf("sub_deferrals after delete = %d, want 0", n)
	}
	var hasSub int
	if err := s.db.QueryRow(`SELECT has_subtitle FROM files WHERE id=?`, id).Scan(&hasSub); err != nil || hasSub != 0 {
		t.Fatalf("has_subtitle after delete = %v (err %v), want 0", hasSub, err)
	}
}

func TestFetchFailureDefersThenRecordsNone(t *testing.T) {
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
	fetch := func() {
		s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: vid, HasSubtitle: false}}, media, newActivityRun("manual"))
	}

	// A 5xx means the provider was unavailable: defer, earn no strike, retry in 1h.
	fetch()
	attempts, last, outcome, retryAt := fileRow(t, s.db, fid)
	if attempts != 0 || outcome != "error" {
		t.Fatalf("after 500 = (%d, %q), want (0, error) — an unavailable provider earns no strike", attempts, outcome)
	}
	if !strings.HasSuffix(last, "Z") {
		t.Fatalf("sub_last_attempt = %q, want the actual check time in RFC3339 UTC (Z)", last)
	}
	ts, err := time.Parse(time.RFC3339, retryAt)
	if err != nil || !strings.HasSuffix(retryAt, "Z") || ts.Location() != time.UTC {
		t.Fatalf("sub_retry_at = %q (parse err %v), want RFC3339 UTC (Z)", retryAt, err)
	}
	if d := ts.Sub(time.Now().Add(time.Hour)); d > 2*time.Minute || d < -2*time.Minute {
		t.Fatalf("first deferral = %s, want ~now+1h", ts)
	}

	// A consecutive deferral backs off to 6h instead of hammering hourly forever.
	fetch()
	attempts, _, _, retryAt = fileRow(t, s.db, fid)
	if attempts != 0 {
		t.Fatalf("sub_attempts after second deferral = %d, want 0", attempts)
	}
	ts, err = time.Parse(time.RFC3339, retryAt)
	if err != nil {
		t.Fatalf("sub_retry_at %q: %v", retryAt, err)
	}
	if d := ts.Sub(time.Now().Add(6 * time.Hour)); d > 2*time.Minute || d < -2*time.Minute {
		t.Fatalf("consecutive deferral = %s, want ~now+6h", ts)
	}

	// Failure then recovery: a genuine none strikes, restores the normal
	// schedule and clears the override.
	atomic.StoreInt32(&mode, 1)
	fetch()
	attempts, _, outcome, retryAt = fileRow(t, s.db, fid)
	if attempts != 1 || outcome != "none" || retryAt != "" {
		t.Fatalf("after 200-empty: attempts=%d outcome=%q retry_at=%q, want 1/none/''", attempts, outcome, retryAt)
	}
}

// A provider that never recovers (OpenSubtitles answering 503 for weeks) must
// not keep a file off the backoff schedule forever: after the allowed run of
// deferrals the next failed check spends an attempt, and the run starts over.
func TestRepeatedDeferralsSpendAnAttempt(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Peppa Pig (2004)", "series")
	vid := "/media/Peppa Pig/Peppa Pig S04E28.mkv"
	insertTestFile(t, s, mid, vid, false)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "k")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()
	s.subdlProv = &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}

	fid := onlyFileID(t, s)
	media := apiMedia{ID: mid, Name: "Peppa Pig", Type: "series", ImdbID: "0426769"}
	fetch := func() {
		s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: vid, HasSubtitle: false}}, media, newActivityRun("retry"))
	}

	for i := 1; i <= deferralsBeforeAttempt; i++ {
		fetch()
		attempts, _, outcome, retryAt := fileRow(t, s.db, fid)
		if attempts != 0 || outcome != "error" || retryAt == "" || fileDeferrals(t, s.db, fid) != i {
			t.Fatalf("deferral %d = (%d, %q, %q, deferrals %d), want (0, error, override, %d)", i, attempts, outcome, retryAt, fileDeferrals(t, s.db, fid), i)
		}
	}

	fetch()
	attempts, last, outcome, retryAt := fileRow(t, s.db, fid)
	if attempts != 1 || outcome != "error" || retryAt != "" || fileDeferrals(t, s.db, fid) != 0 {
		t.Fatalf("after the run = (%d, %q, %q, deferrals %d), want (1, error, no override, 0)", attempts, outcome, retryAt, fileDeferrals(t, s.db, fid))
	}
	checked, err := time.Parse(time.RFC3339, last)
	if err != nil {
		t.Fatalf("sub_last_attempt %q: %v", last, err)
	}
	if next, ok := retryDeadline(last, attempts, retryAt); !ok || !next.Equal(checked.Add(24*time.Hour)) {
		t.Fatalf("next check = %s (%v), want the 24h backoff step %s", next, ok, checked.Add(24*time.Hour))
	}

	fetch()
	attempts, _, _, retryAt = fileRow(t, s.db, fid)
	if attempts != 1 || retryAt == "" || fileDeferrals(t, s.db, fid) != 1 {
		t.Fatalf("next failure = (%d, %q, deferrals %d), want a fresh deferral (1, override, 1)", attempts, retryAt, fileDeferrals(t, s.db, fid))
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
		{"Peppa Pig S04E28.mkv", "Peppa Pig", 24 * time.Hour, 1, false},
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
	attempts, _, outcome, _ := fileRow(t, s.db, ids[0])
	if attempts != 2 || outcome != "none" {
		t.Fatalf("due row after sweep = (%d, %q), want (2, none)", attempts, outcome)
	}
	for i := 1; i < len(ids); i++ {
		a, last, _, _ := fileRow(t, s.db, ids[i])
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

func TestRetryDeadline(t *testing.T) {
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	override := now.Add(time.Hour).UTC().Format(time.RFC3339)

	// An override schedules even at 0 attempts and wins over a due backoff.
	next, ok := retryDeadline(now.Add(-48*time.Hour).UTC().Format(time.RFC3339), 1, override)
	if !ok || !next.Equal(now.Add(time.Hour)) {
		t.Fatalf("override = (%v, %v), want %v scheduled", next, ok, now.Add(time.Hour))
	}
	// The exact due boundary is inclusive: due once now reaches the moment.
	next, _ = retryDeadline("", 0, now.UTC().Format(time.RFC3339))
	if now.Before(next) {
		t.Fatal("now == override must be due")
	}
	if past := now.Add(-time.Second); !past.Before(next) {
		t.Fatal("1s before the override must not be due")
	}
	if future := now.Add(time.Second); future.Before(next) {
		t.Fatal("1s after the override must be due")
	}

	// Without an override the escalating backoff is unchanged.
	next, ok = retryDeadline(now.Add(-25*time.Hour).UTC().Format(time.RFC3339), 1, "")
	if !ok || !next.Equal(now.Add(-time.Hour)) || now.Before(next) {
		t.Fatalf("backoff due = (%v, %v), want %v due", next, ok, now.Add(-time.Hour))
	}
	next, ok = retryDeadline(now.Add(-23*time.Hour).UTC().Format(time.RFC3339), 1, "")
	if !ok || !now.Before(next) {
		t.Fatalf("fresh backoff = (%v, %v), want not due yet", next, ok)
	}

	// Terminal, never-queued and corrupt rows schedule nothing.
	if _, ok = retryDeadline("", 6, override); ok {
		t.Fatal("an unavailable provider must not revive an exhausted file")
	}
	if _, ok = retryDeadline(now.Add(-48*time.Hour).UTC().Format(time.RFC3339), 6, ""); ok {
		t.Fatal("attempt 6 is terminal, must not schedule")
	}
	if _, ok = retryDeadline("", 0, ""); ok {
		t.Fatal("never-attempted rows must not schedule")
	}
	if _, ok = retryDeadline("garbage", 1, ""); ok {
		t.Fatal("corrupt last_attempt must not schedule")
	}
	// A corrupt override falls back to the backoff schedule, it does not kill the row.
	if next, ok = retryDeadline(now.Add(-25*time.Hour).UTC().Format(time.RFC3339), 1, "garbage"); !ok || !next.Equal(now.Add(-time.Hour)) {
		t.Fatalf("corrupt override = (%v, %v), want the backoff schedule", next, ok)
	}

	if ts, ok := parseRetryOverride("2026-12-13T12:00:00Z"); !ok || ts.Location() != time.UTC {
		t.Fatalf("parseRetryOverride = (%v, %v), want UTC", ts, ok)
	}
	if _, ok = parseRetryOverride(""); ok {
		t.Fatal("empty override must be absent")
	}
	if _, ok = parseRetryOverride("garbage"); ok {
		t.Fatal("corrupt override must be absent")
	}
}

func TestDeferralOverride(t *testing.T) {
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	blocked := &subdlProvider{}
	blocked.blocker.set(now.Add(30 * time.Minute))
	providers := []subtitleProvider{blocked, &wyzieProvider{}}
	prev := now.Add(-time.Hour).UTC().Format(time.RFC3339)

	cases := []struct {
		name  string
		trace []providerAttempt
		prev  string
		want  time.Time
	}{
		{"quota uses the provider's actual reset", []providerAttempt{{"subdl", "quota"}}, "", now.Add(30 * time.Minute)},
		{"earliest of quota and transient wins", []providerAttempt{{"subdl", "quota"}, {"wyzie", "error"}}, "", now.Add(30 * time.Minute)},
		{"first transient deferral is 1h", []providerAttempt{{"subdl", "error"}}, "", now.Add(time.Hour)},
		{"consecutive deferrals back off to 6h", []providerAttempt{{"subdl", "error"}}, prev, now.Add(6 * time.Hour)},
		{"mixed error+none still defers", []providerAttempt{{"subdl", "error"}, {"wyzie", "none"}}, "", now.Add(time.Hour)},
		{"timeout defers like a transient", []providerAttempt{{"wyzie", "timeout"}}, "", now.Add(time.Hour)},
		{"skipped only defers 24h", []providerAttempt{{"wyzie", "skipped"}}, "", now.Add(24 * time.Hour)},
		{"skipped plus quota defers at the reset", []providerAttempt{{"wyzie", "skipped"}, {"subdl", "quota"}}, "", now.Add(30 * time.Minute)},
	}
	for _, c := range cases {
		if got := deferralOverride(c.trace, providers, c.prev, now); !got.Equal(c.want) {
			t.Errorf("%s: deferralOverride = %s, want %s", c.name, got.UTC(), c.want)
		}
	}
}

func TestDeferralQuotaUsesResetDeadline(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Inception (2010)", "movie")
	dir := t.TempDir()
	vid := filepath.Join(dir, "Inception.mkv")
	insertTestFile(t, s, mid, vid, false)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "k")

	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"status":true,"subtitles":[]}`)
	}))
	defer srv.Close()

	// A provider's local offset must not affect the sweep's UTC text comparison.
	reset := time.Now().Add(3 * time.Hour).In(time.FixedZone("UTC+9", 9*60*60))
	p := &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}
	p.blocker.set(reset)
	s.subdlProv = p

	fid := onlyFileID(t, s)
	media := apiMedia{ID: mid, Name: "Inception", Type: "movie", ImdbID: "0426769"}
	fetch := func() {
		s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: vid, HasSubtitle: false}}, media, newActivityRun("manual"))
	}

	// A quota deferral uses the provider's actual reset, never the transient delay.
	fetch()
	attempts, _, outcome, retryAt := fileRow(t, s.db, fid)
	if attempts != 0 || outcome != "error" {
		t.Fatalf("quota deferral = (%d, %q), want (0, error) — no strike", attempts, outcome)
	}
	if want := reset.UTC().Format(time.RFC3339); retryAt != want {
		t.Fatalf("sub_retry_at = %q, want the quota reset %q", retryAt, want)
	}

	// A consecutive deferral keeps the real reset; the 6h backoff must not
	// pull the check earlier than the quota can recover.
	fetch()
	if _, _, _, retryAt = fileRow(t, s.db, fid); retryAt != reset.UTC().Format(time.RFC3339) {
		t.Fatalf("consecutive quota deferral sub_retry_at = %q, want unchanged %q", retryAt, reset.UTC().Format(time.RFC3339))
	}

	if got := calls.Load(); got != 0 {
		t.Fatalf("blocked provider made %d HTTP calls", got)
	}

	// Recovery: an unblocked provider answering empty is a genuine none —
	// strike, normal schedule, override cleared.
	s.subdlProv = &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}
	fetch()
	attempts, _, outcome, retryAt = fileRow(t, s.db, fid)
	if calls.Load() == 0 || attempts != 1 || outcome != "none" || retryAt != "" {
		t.Fatalf("after recovery: %d calls, (%d, %q, %q), want a search and (1, none, '')", calls.Load(), attempts, outcome, retryAt)
	}
}

func TestSweepRetryableDeferrals(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "subdl")
	setSetting(s.db, settingSubDLApiKey, "k")

	var mu sync.Mutex
	hits := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		for name := range hits {
			if strings.Contains(r.URL.RawQuery, name) {
				hits[name]++
			}
		}
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"status":true,"subtitles":[]}`)
	}))
	defer srv.Close()
	s.subdlProv = &subdlProvider{apiKey: "k", hc: srv.Client(), base: srv.URL}

	now := time.Now().UTC()
	rfc := func(t time.Time) string { return t.Format(time.RFC3339) }
	specs := []struct {
		name     string
		hasSub   bool
		attempts int
		last     string
		outcome  string
		retryAt  string
	}{
		{"Deferred", false, 0, "", "error", rfc(now.Add(-time.Minute))},                       // override at 0 attempts: swept
		{"Boundary", false, 0, "", "error", rfc(now)},                                         // exact due boundary: swept
		{"Future", false, 1, rfc(now.Add(-48 * time.Hour)), "error", rfc(now.Add(time.Hour))}, // override wins over a due backoff
		{"Never", false, 0, "", "", ""},                                                       // never queued: protected
		{"Corrupt", false, 0, "", "error", "garbage"},                                         // corrupt override: excluded
		{"Recent", false, 1, rfc(now.Add(-time.Hour)), "error", ""},                           // the 24h prefilter still guards schedule rows
		{"Hassub", true, 0, "", "error", rfc(now.Add(-time.Hour))},                            // has a subtitle: excluded
	}
	ids := map[string]int64{}
	for _, sp := range specs {
		mid := insertTestMedia(t, s, sp.name, "series")
		s.db.Exec(`UPDATE media SET imdb_id=? WHERE id=?`, "tt000000"+sp.name, mid)
		insertTestFile(t, s, mid, "/media/"+sp.name+"/"+sp.name+" S01E01.mkv", sp.hasSub)
		var id int64
		if err := s.db.QueryRow(`SELECT id FROM files WHERE media_id=?`, mid).Scan(&id); err != nil {
			t.Fatalf("select file for %s: %v", sp.name, err)
		}
		ids[sp.name] = id
		if _, err := s.db.Exec(`UPDATE files SET sub_attempts=?, sub_last_attempt=?, sub_last_outcome=?, sub_retry_at=? WHERE id=?`,
			sp.attempts, sp.last, sp.outcome, sp.retryAt, id); err != nil {
			t.Fatalf("seed %s: %v", sp.name, err)
		}
		mu.Lock()
		hits[sp.name] = 0
		mu.Unlock()
	}

	s.sweepRetryable(now)

	mu.Lock()
	deferredHits := hits["Deferred"] + hits["Boundary"]
	mu.Unlock()
	for _, swept := range []string{"Deferred", "Boundary"} {
		mu.Lock()
		h := hits[swept]
		mu.Unlock()
		if h == 0 {
			t.Fatalf("%s was due but never fetched", swept)
		}
		attempts, last, outcome, retryAt := fileRow(t, s.db, ids[swept])
		if attempts != 1 || outcome != "none" || retryAt != "" {
			t.Fatalf("%s after sweep = (%d, %q, %q), want (1, none, '')", swept, attempts, outcome, retryAt)
		}
		if !strings.HasSuffix(last, "Z") {
			t.Fatalf("%s sub_last_attempt = %q, want RFC3339 UTC (Z)", swept, last)
		}
	}
	for _, untouched := range []string{"Future", "Never", "Corrupt", "Recent", "Hassub"} {
		mu.Lock()
		h := hits[untouched]
		mu.Unlock()
		if h != 0 {
			t.Fatalf("%s fetched %d times, want 0", untouched, h)
		}
	}
	fa, fl, fo, fr := fileRow(t, s.db, ids["Future"])
	if fa != 1 || fo != "error" || fl != specs[2].last || fr != specs[2].retryAt {
		t.Fatalf("Future row touched: (%d, %q, %q, %q)", fa, fl, fo, fr)
	}

	// A second sweep at the same instant must not refetch: the swept rows are
	// back on the normal schedule and everything else is still not due.
	s.sweepRetryable(now)
	mu.Lock()
	defer mu.Unlock()
	if hits["Deferred"]+hits["Boundary"] != deferredHits {
		t.Fatalf("second sweep refetched: hits %d, want %d", hits["Deferred"]+hits["Boundary"], deferredHits)
	}
}

func TestDeferralSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DB_PATH", dir)
	db1, err := openDB(dir)
	if err != nil {
		t.Fatalf("openDB: %v", err)
	}
	mid, err := upsertMedia(db1, "/media/Peppa Pig", "Peppa Pig", "series")
	if err != nil {
		t.Fatalf("upsertMedia: %v", err)
	}
	path := "/media/Peppa Pig/Peppa Pig S01E01.mkv"
	if err := upsertFile(db1, mid, path, nil, nil, false, ""); err != nil {
		t.Fatalf("upsertFile: %v", err)
	}
	var id int64
	if err := db1.QueryRow(`SELECT id FROM files WHERE path=?`, path).Scan(&id); err != nil {
		t.Fatalf("select file: %v", err)
	}
	future := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	if _, err := db1.Exec(`UPDATE files SET sub_last_outcome='error', sub_retry_at=? WHERE id=?`, future, id); err != nil {
		t.Fatalf("seed deferral: %v", err)
	}
	if err := db1.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	// Process restart: the migration is a no-op and the persisted override
	// — all retry state lives in the DB — comes back untouched.
	db2, err := openDB(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer db2.Close()
	attempts, last, outcome, retryAt := fileRow(t, db2, id)
	if attempts != 0 || last != "" || outcome != "error" || retryAt != future {
		t.Fatalf("after restart = (%d, %q, %q, %q), want (0, '', error, %q)", attempts, last, outcome, retryAt, future)
	}
}

func TestSuccessfulFallbackClearsDeferral(t *testing.T) {
	s := newTestServer(t)
	dir := t.TempDir()
	vid := filepath.Join(dir, "Inception.mkv")
	mid := insertTestMedia(t, s, "Inception (2010)", "movie")
	insertTestFile(t, s, mid, vid, false)
	setSetting(s.db, settingProviderOrder, "opensubtitles")
	setSetting(s.db, settingOSUsername, "u")
	setSetting(s.db, settingOSPassword, "p")
	setSetting(s.db, settingOSApiKey, "k")

	// Seed a prior deferral so a success must clear it.
	fid := onlyFileID(t, s)
	past := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	if _, err := s.db.Exec(`UPDATE files SET sub_last_outcome='error', sub_retry_at=? WHERE id=?`, past, fid); err != nil {
		t.Fatalf("seed deferral: %v", err)
	}

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/subtitles":
			io.WriteString(w, `{"data":[{"attributes":{"release":"Inception.2010.1080p.BDRip","files":[{"file_id":42}]}}]}`)
		case "/download":
			io.WriteString(w, `{"link":"`+srvURL+`/file.srt"}`)
		case "/file.srt":
			w.Header().Set("Content-Type", "text/plain")
			io.WriteString(w, "1\n00:00:01,000 --> 00:00:02,000\nhi\n")
		default: // login and anything else
			io.WriteString(w, `{}`)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	p := &openSubtitlesProvider{}
	p.cl = &client{hc: srv.Client(), base: srv.URL, apiKey: "k", username: "u", password: "p", token: "t"}
	p.cl.blocker = &p.blocker
	s.osProvider = p

	media := apiMedia{ID: mid, Name: "Inception", Type: "movie", ImdbID: "0426769"}
	res := s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: vid, HasSubtitle: false}}, media, newActivityRun("manual"))
	if res["downloaded"] != 1 {
		t.Fatalf("fetch result = %v, want 1 downloaded", res)
	}
	data, err := os.ReadFile(filepath.Join(dir, "Inception.srt"))
	if err != nil || !strings.Contains(string(data), "hi") {
		t.Fatalf("srt on disk = %q (err %v), want the downloaded content", data, err)
	}
	var hasSub int
	var subName string
	if err := s.db.QueryRow(`SELECT has_subtitle, subtitle_name FROM files WHERE id=?`, fid).Scan(&hasSub, &subName); err != nil {
		t.Fatalf("select file: %v", err)
	}
	if hasSub != 1 || subName != "Inception.srt" {
		t.Fatalf("file = (%d, %q), want (1, Inception.srt)", hasSub, subName)
	}
	// Success wins: the deferral override is cleared, no strike recorded.
	attempts, _, _, retryAt := fileRow(t, s.db, fid)
	if attempts != 0 || retryAt != "" {
		t.Fatalf("after success = (%d, %q), want (0, '') — success clears the deferral", attempts, retryAt)
	}
}
