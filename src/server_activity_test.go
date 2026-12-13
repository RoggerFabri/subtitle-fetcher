package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func activityGET[T any](t *testing.T, s *server, suffix string) []T {
	t.Helper()
	w := httptest.NewRecorder()
	s.routes().ServeHTTP(w, httptest.NewRequest("GET", "/api/activity"+suffix, nil))
	var rows []T
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil || rows == nil {
		t.Fatalf("activity: %d %s", w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "private-value") {
		t.Fatal("history exposed provider or filesystem details")
	}
	return rows
}

func TestActivityFallbackAndPicker(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Show", "series")
	video := filepath.Join(t.TempDir(), "Show S01E02.mkv")
	insertTestFile(t, s, mid, video, false)
	fid := onlyFileID(t, s)
	setSetting(s.db, settingProviderOrder, "subdl,wyzie")
	setSetting(s.db, settingSubDLApiKey, "private-value")
	setSetting(s.db, settingWyzieApiKey, "test")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/subdl":
			w.WriteHeader(429)
			fmt.Fprint(w, `{"message":"daily limit"}`)
		case "/wyzie":
			fmt.Fprintf(w, `[{"release":"Show S01E02","url":"http://%s/content?token=private-value"}]`, r.Host)
		case "/content":
			fmt.Fprint(w, "1\n00:00:00,000 --> 00:00:01,000\nHello\n")
		default:
			http.Error(w, "private-value", http.StatusServiceUnavailable)
		}
	}))
	defer upstream.Close()
	s.subdlProv = &subdlProvider{apiKey: "private-value", hc: upstream.Client(), base: upstream.URL + "/subdl"}
	s.wyzieProv = &wyzieProvider{apiKey: "test", hc: upstream.Client(), base: upstream.URL + "/wyzie"}
	m := apiMedia{ID: mid, Name: "Show", Type: "series", ImdbID: "123"}
	s.fetchSubtitlesForFiles([]apiFile{{ID: fid, Path: video}}, m, newActivityRun("retry"))
	rows := activityGET[activitySummary](t, s, "")
	if len(rows) != 1 || rows[0].Downloaded != 1 || rows[0].Errors != 0 || rows[0].Source != "retry" {
		t.Fatalf("fallback success counted incorrectly: %+v", rows)
	}
	files := activityGET[activityFile](t, s, "/"+rows[0].Run)
	if len(files) != 1 || files[0].File != filepath.Base(video) || len(files[0].Attempts) != 2 || files[0].Attempts[0].Outcome != "quota" || files[0].Attempts[1] != (providerAttempt{"wyzie", "downloaded"}) {
		t.Fatalf("unexpected attempts: %+v", files)
	}
	for _, path := range []string{"failed", "content"} {
		w := httptest.NewRecorder()
		body := strings.NewReader(`{"token":"wyzie:` + upstream.URL + `/` + path + `?key=private-value"}`)
		s.routes().ServeHTTP(w, httptest.NewRequest("POST", fmt.Sprintf("/api/download/file/%d", fid), body))
		if (w.Code == 200) != (path == "content") {
			t.Fatalf("picker %s: %d", path, w.Code)
		}
	}
	rows = activityGET[activitySummary](t, s, "")
	if len(rows) != 3 || rows[0].Source != "picker" || rows[0].Downloaded != 1 || rows[1].Errors != 1 {
		t.Fatalf("picker attempts: %+v", rows)
	}
}

func TestWyzieDownloadQuotaDefersUntilReset(t *testing.T) {
	s := newTestServer(t)
	mid := insertTestMedia(t, s, "Film", "movie")
	video := filepath.Join(t.TempDir(), "Film.mkv")
	insertTestFile(t, s, mid, video, false)
	setSetting(s.db, settingProviderOrder, "wyzie")
	setSetting(s.db, settingWyzieApiKey, "test")
	reset := time.Now().UTC().Truncate(time.Second).Add(3 * time.Hour)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/search" {
			fmt.Fprintf(w, `[{"release":"Film","url":"http://%s/content"}]`, r.Host)
			return
		}
		w.WriteHeader(http.StatusTooManyRequests)
		fmt.Fprintf(w, `{"message":"Daily request limit reached","reset_at":%d}`, reset.Unix())
	}))
	defer upstream.Close()
	s.wyzieProv = &wyzieProvider{apiKey: "test", hc: upstream.Client(), base: upstream.URL + "/search"}
	run := newActivityRun("manual")
	s.fetchSubtitlesForFiles([]apiFile{{ID: onlyFileID(t, s), Path: video}},
		apiMedia{ID: mid, Name: "Film", Type: "movie", ImdbID: "123"}, run)
	rows := queueItems(t, s)
	if len(rows) != 1 || rows[0].Attempts != 0 || rows[0].NextDue == nil || *rows[0].NextDue != reset.Format(time.RFC3339) {
		t.Fatalf("download quota did not survive the search: %+v", rows)
	}
	if _, _, _, stored := fileRow(t, s.db, rows[0].ID); stored != reset.Format(time.RFC3339) {
		t.Fatalf("stored deadline %q must match the UTC sweep cutoff %q", stored, reset.Format(time.RFC3339))
	}
	files := activityGET[activityFile](t, s, "/"+run.id)
	if len(files) != 1 || len(files[0].Attempts) != 1 || files[0].Attempts[0].Outcome != "quota" {
		t.Fatalf("download quota absent from activity: %+v", files)
	}
}

func TestActivityRetentionAndRestart(t *testing.T) {
	s := newTestServer(t)
	if len(activityGET[activitySummary](t, s, "")) != 0 {
		t.Fatal("new library has fabricated activity")
	}
	run := newActivityRun("new")
	for i := 1; i <= 3; i++ {
		s.recordActivity(run, apiMedia{ID: int64(i), Name: "Title"}, apiFile{Path: "/private-value/file.mkv"}, "none", []providerAttempt{{"subdl", "none"}})
	}
	if _, err := s.db.Exec(`UPDATE activity SET at = ? WHERE media_id=1`, time.Now().Add(-31*24*time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if files := activityGET[activityFile](t, s, "/"+run.id); len(files) != 2 {
		t.Fatalf("expired file in detail: %+v", files)
	}
	s.db.Close()
	db, err := openDB("")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s.db = db
	rows := activityGET[activitySummary](t, s, "")
	if len(rows) != 2 || rows[0].Run != rows[1].Run || rows[0].None != 1 {
		t.Fatalf("lost shared run on restart: %+v", rows)
	}
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM activity`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("pruning: %d %v", count, err)
	}
}
