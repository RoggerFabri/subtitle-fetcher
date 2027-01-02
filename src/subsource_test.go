package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// SubSource answers season-level searches: one movie entry per season, no
// episode parameter, and downloads are ZIP packs whose members are named
// "Show.EpNN...srt" — a token parseEpisodeRef deliberately does not read.
// Fixtures mirror the live API observed 2027-01-02 (Ergo Proxy tt0791205).

const ergoIMDBSearch = `{"success":true,"data":[
 {"movieId":108353,"title":"Ergo Proxy","type":"tvseries","imdbId":"tt0791205","season":1,"subtitleCount":28},
 {"movieId":120827,"title":"Ergo Proxy","type":"tvseries","imdbId":"tt0791205","season":0,"subtitleCount":0}]}`

func ergoRows(ids ...int) string {
	rows := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		rows = append(rows, map[string]any{
			"subtitleId": id, "language": "english", "size": 23415, "downloads": 4120,
			"releaseInfo": []string{"Arigatou.Ergo.Proxy.480p.[x264.AAC].Dual-Audio"},
		})
	}
	b, _ := json.Marshal(map[string]any{
		"success":    true,
		"data":       rows,
		"pagination": map[string]any{"page": 1, "limit": 20, "total": len(rows), "pages": 1},
	})
	return string(b)
}

// subsourceTestPack builds a ZIP of "name:content" members.
func subsourceTestPack(t *testing.T, members ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, m := range members {
		name, content, _ := strings.Cut(m, ":")
		fw, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create: %v", err)
		}
		fw.Write([]byte(content))
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buf.Bytes()
}

type subsourceTestTransport func(*http.Request) (*http.Response, error)

func (f subsourceTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonTestResponse(content string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header),
		Body: io.NopCloser(strings.NewReader(content))}
}

func bodyTestResponse(status int, contentType string, body []byte) *http.Response {
	return &http.Response{StatusCode: status,
		Header: http.Header{"Content-Type": []string{contentType}},
		Body:   io.NopCloser(bytes.NewReader(body))}
}

func subsourceTestProvider(handler func(*http.Request) (*http.Response, error)) *subsourceProvider {
	return &subsourceProvider{
		apiKey: "test-key",
		base:   "https://subsource.test/api/v1",
		hc:     &http.Client{Transport: subsourceTestTransport(handler)},
	}
}

// seasonDir creates a "Season 01" folder with the given episode stems as
// sibling .mkv files, so episodeStem infers "S01E<nn>" through the real
// inference path (only season 1 is inferred, and inference needs sibling
// files to spot the changing number). It returns the LAST stem's path —
// list the episode under test last.
func seasonDir(t *testing.T, episodes ...int) (dir, target string) {
	t.Helper()
	dir = filepath.Join(t.TempDir(), "Season 01")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, ep := range episodes {
		name := fmt.Sprintf("[Judas] Ergo Proxy - %02d.mkv", ep)
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir, filepath.Join(dir, fmt.Sprintf("[Judas] Ergo Proxy - %02d.mkv", episodes[len(episodes)-1]))
}

func TestSubsourceFetchSeasonPack(t *testing.T) {
	dir, video := seasonDir(t, 9, 23, 10)
	pack := subsourceTestPack(t,
		"Arigatou.Ergo.Proxy.Ep09.[x264.AAC].srt:EP09-SUB",
		"Arigatou.Ergo.Proxy.Ep10.[x264.AAC].srt:EP10-SUB",
		"Arigatou.Ergo.Proxy.Ep23.[x264.AAC].srt:EP23-SUB",
		"files.txt:notasubtitle",
	)
	var queries []string
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		if got := r.Header.Get("X-API-Key"); got != "test-key" {
			t.Errorf("X-API-Key = %q, want test-key", got)
		}
		queries = append(queries, r.URL.Path+"?"+r.URL.RawQuery)
		switch {
		case strings.HasSuffix(r.URL.Path, "/movies/search"):
			q := r.URL.Query()
			if q.Get("searchType") != "imdb" || q.Get("imdb") != "tt0791205" {
				t.Errorf("movie search params = %v", q)
			}
			return jsonTestResponse(ergoIMDBSearch), nil
		case strings.HasSuffix(r.URL.Path, "/subtitles"):
			q := r.URL.Query()
			if q.Get("movieId") != "108353" || q.Get("language") != "english" {
				t.Errorf("subtitle params = %v, want season-1 entry and english", q)
			}
			return jsonTestResponse(ergoRows(339735)), nil
		case strings.HasSuffix(r.URL.Path, "/download"):
			return bodyTestResponse(http.StatusOK, "application/zip", pack), nil
		}
		t.Errorf("unexpected path %s", r.URL.Path)
		return jsonTestResponse(`{"success":false}`), nil
	})

	ok, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if !ok || outcome != "" {
		t.Fatalf("got (%v, %q), want (true, \"\")", ok, outcome)
	}
	srt, err := os.ReadFile(strings.TrimSuffix(video, ".mkv") + ".srt")
	if err != nil {
		t.Fatalf("subtitle not written: %v", err)
	}
	if string(srt) != "EP10-SUB" {
		t.Fatalf("subtitle = %q, want the Ep10 member", srt)
	}
	_ = dir
	if len(queries) != 3 {
		t.Fatalf("queries = %q, want search, subtitles, download", queries)
	}
}

func TestSubsourceSeasonSelection(t *testing.T) {
	// A Season 02 file whose stem stays unnumbered (inference is S1-only)
	// must not guess between the S0 and S1 entries.
	dir := filepath.Join(t.TempDir(), "Season 02")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	video := filepath.Join(dir, "[Judas] Ergo Proxy - 21.mkv")
	calls := 0
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		calls++
		return jsonTestResponse(ergoIMDBSearch), nil
	})
	ok, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if ok || outcome != "none" || calls != 1 {
		t.Fatalf("got (%v, %q) after %d calls, want (false, none) after 1", ok, outcome, calls)
	}
}

func TestSubsourceDropsNonEnglishRow(t *testing.T) {
	_, video := seasonDir(t, 10)
	rows := `{"success":true,"data":[{"subtitleId":1,"language":"german","releaseInfo":["Arigatou.Ergo.Proxy.German"]}],"pagination":{"page":1,"pages":1}}`
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/movies/search") {
			return jsonTestResponse(ergoIMDBSearch), nil
		}
		return jsonTestResponse(rows), nil
	})
	ok, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if ok || outcome != "none" {
		t.Fatalf("got (%v, %q), want (false, none)", ok, outcome)
	}
}

func TestSubsourceTextFallback(t *testing.T) {
	// No IMDb id: text search by show name; entries whose title does not
	// contain the show are ignored ("pj masks" really returns "The Mask").
	_, video := seasonDir(t, 4, 5, 6)
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/movies/search"):
			q := r.URL.Query()
			if q.Get("searchType") != "text" || q.Get("q") != "Peppa Pig" {
				t.Errorf("text search params = %v", q)
			}
			return jsonTestResponse(`{"success":true,"data":[{"movieId":5,"title":"Peppa's Christmas Special","season":1}]}`), nil
		case strings.HasSuffix(r.URL.Path, "/subtitles"):
			t.Errorf("must not fetch subtitles for a non-matching title")
			return jsonTestResponse(`{"success":true,"data":[]}`), nil
		}
		return jsonTestResponse(`{"success":false}`), nil
	})
	ok, outcome := p.FetchSubtitle(video, "Peppa Pig", nil, "", "series", &sync.Mutex{})
	if ok || outcome != "none" {
		t.Fatalf("got (%v, %q), want (false, none)", ok, outcome)
	}

	// An exact-title entry is used.
	p2 := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/movies/search"):
			return jsonTestResponse(`{"success":true,"data":[{"movieId":5,"title":"Peppa Pig","season":1}]}`), nil
		case strings.HasSuffix(r.URL.Path, "/subtitles"):
			return jsonTestResponse(`{"success":true,"data":[{"subtitleId":7,"language":"english","releaseInfo":["Peppa.Pig.Ep05.srt"]}],"pagination":{"page":1,"pages":1}}`), nil
		case strings.HasSuffix(r.URL.Path, "/download"):
			// The video is episode 06 (last of 4, 5, 6); the pack member must
			// match it — a mismatched lone member is rejected, not written.
			return bodyTestResponse(http.StatusOK, "application/zip", subsourceTestPack(t, "Peppa.Pig.Ep06.srt:PEPPA-SUB")), nil
		}
		return jsonTestResponse(`{"success":false}`), nil
	})
	ok, outcome = p2.FetchSubtitle(video, "Peppa Pig", nil, "", "series", &sync.Mutex{})
	if !ok || outcome != "" {
		t.Fatalf("got (%v, %q), want (true, \"\")", ok, outcome)
	}
	srt, _ := os.ReadFile(strings.TrimSuffix(video, ".mkv") + ".srt")
	if string(srt) != "PEPPA-SUB" {
		t.Fatalf("subtitle = %q", srt)
	}
}

func TestSubsourcePagination(t *testing.T) {
	_, video := seasonDir(t, 9, 11, 10)
	pages := 0
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/movies/search"):
			return jsonTestResponse(ergoIMDBSearch), nil
		case strings.HasSuffix(r.URL.Path, "/subtitles"):
			pages++
			if r.URL.Query().Get("page") == "2" {
				return jsonTestResponse(`{"success":true,"data":[{"subtitleId":2,"language":"english","releaseInfo":["Ergo.Proxy.S01E10.720p"]}],"pagination":{"page":2,"pages":2}}`), nil
			}
			return jsonTestResponse(`{"success":true,"data":[{"subtitleId":1,"language":"english","releaseInfo":["Ergo.Proxy.S01E10.1080p"]}],"pagination":{"page":1,"pages":2}}`), nil
		case strings.HasSuffix(r.URL.Path, "/download"):
			if r.URL.Path != "/api/v1/subtitles/1/download" {
				t.Errorf("downloaded %s, want the first-ranked row's id 1", r.URL.Path)
			}
			return bodyTestResponse(http.StatusOK, "application/zip", subsourceTestPack(t, "Ergo.Proxy.S01E10.1080p.srt:P1")), nil
		}
		return jsonTestResponse(`{"success":false}`), nil
	})
	ok, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if !ok || outcome != "" || pages != 2 {
		t.Fatalf("got (%v, %q) after %d subtitle pages, want (true, \"\") after 2", ok, outcome, pages)
	}
}

func TestSubsourceDailyLimit(t *testing.T) {
	now := time.Now()
	calls := 0
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		calls++
		resp := bodyTestResponse(http.StatusTooManyRequests, "application/json", []byte(`{"error":"daily limit reached"}`))
		return resp, nil
	})
	_, video := seasonDir(t, 10)
	ok, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if ok || outcome != "quota" {
		t.Fatalf("got (%v, %q), want (false, quota)", ok, outcome)
	}
	ok, outcome = p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if ok || outcome != "quota" || calls != 1 {
		t.Fatalf("blocked state leak: (%v, %q) after %d calls, want (false, quota) after 1", ok, outcome, calls)
	}
	until, active := p.quotaDeadlineAt(now)
	if !active || !until.Equal(nextUTCMidnight(now)) {
		t.Fatalf("quotaDeadlineAt = %v active=%v, want next UTC midnight", until, active)
	}
}

func TestSubsourceBurstPause(t *testing.T) {
	calls := 0
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		calls++
		resp := bodyTestResponse(http.StatusTooManyRequests, "application/json", []byte(`{"error":"rate limit"}`))
		resp.Header.Set("Retry-After", "30")
		return resp, nil
	})
	_, video := seasonDir(t, 10)
	_, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if outcome != "error" {
		t.Fatalf("outcome = %q, want error (burst pause, not quota)", outcome)
	}
	_, outcome2 := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if outcome2 != "error" || calls != 1 {
		t.Fatalf("gate not paused: (%q) after %d calls", outcome2, calls)
	}
}

func TestSubsourceSearchCandidates(t *testing.T) {
	_, video := seasonDir(t, 9, 10)
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/movies/search"):
			return jsonTestResponse(ergoIMDBSearch), nil
		case strings.HasSuffix(r.URL.Path, "/subtitles"):
			return jsonTestResponse(`{"success":true,"data":[
 {"subtitleId":339735,"language":"english","downloads":4120,"releaseInfo":["Arigatou.Ergo.Proxy.480p.[x264.AAC].Dual-Audio"]},
 {"subtitleId":339736,"language":"english","releaseInfo":["Ergo.Proxy.S01E10.720p"]},
 {"subtitleId":339737,"language":"german","releaseInfo":["Ergo.Proxy.German"]}],
 "pagination":{"page":1,"pages":1}}`), nil
		}
		return jsonTestResponse(`{"success":false}`), nil
	})
	cands, err := p.SearchSubtitles(video, "Ergo Proxy", nil, "0791205", "series")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(cands) != 2 {
		t.Fatalf("got %d candidates (%+v), want 2 english rows", len(cands), cands)
	}
	c := cands[0]
	if c.Provider != "subsource" || c.Token != "subsource:339735" || c.Language != "en" ||
		c.Name != "Arigatou.Ergo.Proxy.480p.[x264.AAC].Dual-Audio" || c.Downloads != 4120 || c.Format != "srt" {
		t.Fatalf("candidate = %+v", c)
	}
}

func TestSubsourceSearchNoIMDB(t *testing.T) {
	calls := 0
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		calls++
		return jsonTestResponse(ergoIMDBSearch), nil
	})
	cands, err := p.SearchSubtitles("/media/x/y.mkv", "Ergo Proxy", nil, "", "series")
	if err != nil || cands != nil || calls != 0 {
		t.Fatalf("got (%v, %v) after %d calls, want (nil, nil) after 0", cands, err, calls)
	}
}

func TestSubsourceDownloadCandidate(t *testing.T) {
	_, video := seasonDir(t, 9, 10)
	pack := subsourceTestPack(t, "Arigatou.Ergo.Proxy.Ep10.[x264.AAC].srt:EP10-SUB")
	calls := 0
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		calls++
		if !strings.HasSuffix(r.URL.Path, "/subtitles/339735/download") {
			t.Errorf("path = %s", r.URL.Path)
		}
		return bodyTestResponse(http.StatusOK, "application/zip", pack), nil
	})
	name, err := p.DownloadCandidate("339735", video)
	if err != nil || name != "[Judas] Ergo Proxy - 10.srt" {
		t.Fatalf("got (%q, %v)", name, err)
	}
	srt, _ := os.ReadFile(strings.TrimSuffix(video, ".mkv") + ".srt")
	if string(srt) != "EP10-SUB" {
		t.Fatalf("subtitle = %q", srt)
	}
	if _, err := p.DownloadCandidate("not-a-number", video); err == nil {
		t.Fatal("bad handle accepted")
	}
	if calls != 1 {
		t.Fatalf("bad handle made %d HTTP calls, want 1", calls)
	}
}

func TestSubsourceLanguage(t *testing.T) {
	for name, want := range map[string]string{
		"english": "en", "german": "de", "french": "fr", "spanish": "es",
		"italian": "it", "dutch": "nl", "portuguese": "pt", "russian": "ru",
		"farsi_persian": "farsi", "": "und",
	} {
		if got := subsourceLanguage(name); got != want {
			t.Errorf("subsourceLanguage(%q) = %q, want %q", name, got, want)
		}
	}
}

// A listed row whose download is gone (404) is a verdict on that link only:
// the next ranked link must still be tried, and an all-dead run is "none",
// not "error" (errors burn the retry ladder, dead links must not).
func TestSubsourceDeadLinkTriesNext(t *testing.T) {
	_, video := seasonDir(t, 9, 10)
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/movies/search"):
			return jsonTestResponse(ergoIMDBSearch), nil
		case strings.HasSuffix(r.URL.Path, "/subtitles"):
			return jsonTestResponse(`{"success":true,"data":[
 {"subtitleId":1,"language":"english","releaseInfo":["Arigatou.Ergo.Proxy.480p"]},
 {"subtitleId":2,"language":"english","releaseInfo":["Arigatou.Ergo.Proxy.720p"]}],
 "pagination":{"page":1,"pages":1}}`), nil
		case strings.HasSuffix(r.URL.Path, "/download"):
			if strings.Contains(r.URL.Path, "/1/") {
				return bodyTestResponse(http.StatusNotFound, "application/json", []byte(`{"error":"not found"}`)), nil
			}
			return bodyTestResponse(http.StatusOK, "application/zip", subsourceTestPack(t, "Arigatou.Ergo.Proxy.Ep10.srt:GOOD")), nil
		}
		return jsonTestResponse(`{"success":false}`), nil
	})
	ok, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if !ok || outcome != "" {
		t.Fatalf("got (%v, %q), want (true, \"\") after the dead first link", ok, outcome)
	}
	srt, _ := os.ReadFile(strings.TrimSuffix(video, ".mkv") + ".srt")
	if string(srt) != "GOOD" {
		t.Fatalf("subtitle = %q", srt)
	}
}

// A lone ZIP member naming a different episode must not be written as the
// target's subtitle: the fallback takes a single member only when no parser
// reads an episode from it (the shared extractSRTForStem rule).
func TestSubsourceSingleMismatchedMemberRejected(t *testing.T) {
	_, video := seasonDir(t, 9, 10)
	pack := subsourceTestPack(t, "Arigatou.Ergo.Proxy.Ep23.[x264.AAC].srt:WRONG")
	p := subsourceTestProvider(func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/movies/search"):
			return jsonTestResponse(ergoIMDBSearch), nil
		case strings.HasSuffix(r.URL.Path, "/subtitles"):
			return jsonTestResponse(`{"success":true,"data":[{"subtitleId":5,"language":"english","releaseInfo":["Arigatou.Ergo.Proxy.480p"]}],"pagination":{"page":1,"pages":1}}`), nil
		case strings.HasSuffix(r.URL.Path, "/download"):
			return bodyTestResponse(http.StatusOK, "application/zip", pack), nil
		}
		return jsonTestResponse(`{"success":false}`), nil
	})
	ok, outcome := p.FetchSubtitle(video, "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})
	if ok || outcome != "error" {
		t.Fatalf("got (%v, %q), want (false, error)", ok, outcome)
	}
	if _, err := os.ReadFile(strings.TrimSuffix(video, ".mkv") + ".srt"); err == nil {
		t.Fatal("wrong-episode subtitle was written")
	}
}
