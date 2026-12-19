package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"
)

func (s *server) fetchFilesFromDB(query string, args ...any) ([]apiFile, error) {
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var files []apiFile
	for rows.Next() {
		var f apiFile
		var season, episode sql.NullInt64
		var hasSub int
		if err := rows.Scan(&f.ID, &f.Path, &season, &episode, &hasSub); err != nil {
			return nil, err
		}
		if season.Valid {
			v := int(season.Int64)
			f.Season = &v
		}
		if episode.Valid {
			v := int(episode.Int64)
			f.Episode = &v
		}
		f.HasSubtitle = hasSub == 1
		f.Name = baseName(f.Path)
		files = append(files, f)
	}
	return files, nil
}

func (s *server) fetchSubtitlesForFiles(files []apiFile, media apiMedia, run activityRun) map[string]any {
	pending := 0
	for _, f := range files {
		if !f.HasSubtitle {
			pending++
		}
	}
	if pending == 0 {
		return map[string]any{"downloaded": 0, "failed": 0}
	}

	providers, err := s.loadProviders()
	if err != nil || len(providers) == 0 {
		for _, file := range files {
			if !file.HasSubtitle {
				s.recordActivity(run, media, file, "error", nil)
			}
		}
		if err != nil {
			return map[string]any{"error": err.Error()}
		}
		return map[string]any{"error": "no providers configured — open Settings and add credentials"}
	}

	for _, p := range providers {
		if err := p.Open(); err != nil {
			fmt.Printf("  [%s] open error: %v\n", p.Name(), err)
		}
	}

	show := showNameFromFolder(media.Name)
	keywords := buildKeywords(show)
	imdbID := media.ImdbID
	if imdbID == "" {
		imdbID = discoverIMDBID(show, media.Type)
		if imdbID != "" {
			s.db.Exec(`UPDATE media SET imdb_id=? WHERE id=?`, imdbID, media.ID)
			media.ImdbID = imdbID
		}
	}

	fmt.Printf("[fetch] %s — %d file(s) to fetch, providers=%v\n", media.Name, pending, func() []string {
		names := make([]string, len(providers))
		for i, p := range providers {
			names[i] = p.Name()
		}
		return names
	}())

	var mu sync.Mutex
	var ok, failed int
	var wg sync.WaitGroup
	sem := make(chan struct{}, s.workers.Load())

	for _, f := range files {
		if f.HasSubtitle {
			continue
		}
		wg.Add(1)
		go func(file apiFile) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-s.ctx.Done():
				return
			}
			if s.ctx.Err() != nil {
				return
			}

			var printMu sync.Mutex
			trace := make([]providerAttempt, 0, len(providers))
			success, outcome := fetchWithProviders(file.Path, show, keywords, imdbID, media.Type, providers, &printMu, &trace)
			// Cancellation is not a provider failure. A saved sidecar, however,
			// must be recorded even if shutdown raced its final write.
			if !success && s.ctx.Err() != nil {
				return
			}

			mu.Lock()
			defer mu.Unlock()
			if success {
				ok++
				outcome = "downloaded"
				subName := ""
				if sp := subtitlePath(file.Path); sp != "" {
					subName = baseName(sp)
				}
				s.db.Exec(`UPDATE files SET has_subtitle=1, subtitle_name=?, sub_retry_at='', sub_deferrals=0 WHERE id=?`, subName, file.ID)
			} else {
				failed++
				// Only a completed search spends an attempt. A later success
				// from another fetch must win over a stale failure.
				checked := time.Now().UTC()
				if outcome == "none" {
					s.db.Exec(`UPDATE files SET sub_attempts=sub_attempts+1, sub_last_attempt=?, sub_last_outcome=?, sub_retry_at='', sub_deferrals=0 WHERE id=? AND has_subtitle=0`,
						checked.Format(time.RFC3339), outcome, file.ID)
				} else {
					var prevRetryAt string
					var deferrals int
					s.db.QueryRow(`SELECT CASE WHEN sub_last_outcome='error' THEN sub_retry_at ELSE '' END, sub_deferrals FROM files WHERE id=?`, file.ID).Scan(&prevRetryAt, &deferrals)
					if deferrals >= deferralsBeforeAttempt {
						// The providers never recovered: count this check so the file
						// joins the backoff schedule, and start a fresh run of deferrals.
						s.db.Exec(`UPDATE files SET sub_attempts=sub_attempts+1, sub_last_attempt=?, sub_last_outcome='error', sub_retry_at='', sub_deferrals=0 WHERE id=? AND has_subtitle=0 AND sub_attempts<6`,
							checked.Format(time.RFC3339), file.ID)
					} else {
						override := deferralOverride(trace, providers, prevRetryAt, checked)
						s.db.Exec(`UPDATE files SET sub_last_attempt=?, sub_last_outcome='error', sub_retry_at=?, sub_deferrals=sub_deferrals+1 WHERE id=? AND has_subtitle=0 AND sub_attempts<6`,
							checked.Format(time.RFC3339), override.UTC().Format(time.RFC3339), file.ID)
					}
				}
			}
			s.recordActivity(run, media, file, outcome, trace)
		}(f)
	}
	wg.Wait()

	for _, p := range providers {
		p.Close()
	}

	fmt.Printf("[fetch] %s — done: %d downloaded, %d failed\n", media.Name, ok, failed)
	return map[string]any{"downloaded": ok, "failed": failed}
}

// deferralOverride picks when to re-check a file whose fetch failed without a
// genuine verdict: the earliest recovery among the failed providers — a quota
// reset for "quota", the transient delay otherwise — or 24h when every
// provider merely skipped for lack of an identifier. The transient delay backs
// off after a consecutive deferral so blocked providers are not hammered every
// hour forever.
func deferralOverride(trace []providerAttempt, providers []subtitleProvider, prevRetryAt string, now time.Time) time.Time {
	transient := deferTransient
	if _, ok := parseRetryOverride(prevRetryAt); ok {
		transient = deferRepeat
	}
	earliest := time.Time{}
	failed, skipped := 0, 0
	for _, a := range trace {
		switch a.Outcome {
		case "quota", "timeout", "error":
			failed++
			d := now.Add(transient)
			for _, p := range providers {
				if p.Name() != a.Provider {
					continue
				}
				if a.Outcome == "quota" {
					d = quotaDeadline(p, now)
				} else if gated, ok := p.(transientBlocker); ok {
					// Respect a long Retry-After without delaying a different
					// provider that can recover sooner.
					if until, active := gated.transientDeadlineAt(now); active && until.After(d) {
						d = until
					}
				}
				break
			}
			if earliest.IsZero() || d.Before(earliest) {
				earliest = d
			}
		case "skipped":
			skipped++
		}
	}
	switch {
	case failed > 0:
		return earliest
	case skipped > 0:
		return now.Add(deferMissingID)
	default:
		return now.Add(transient)
	}
}

func (s *server) handleFetchMedia(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		jsonError(w, "bad id", http.StatusBadRequest)
		return
	}
	var m apiMedia
	if err := s.db.QueryRow(`SELECT id, name, type, imdb_id FROM media WHERE id=?`, id).Scan(&m.ID, &m.Name, &m.Type, &m.ImdbID); err != nil {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	files, err := s.fetchFilesFromDB(`SELECT id, path, season, episode, has_subtitle FROM files WHERE media_id=? AND has_subtitle=0`, id)
	if err != nil {
		jsonError(w, err.Error(), 500)
		return
	}
	jsonOK(w, s.fetchSubtitlesForFiles(files, m, manualRun(r)))
}

func (s *server) handleFetchSeason(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	season, err2 := strconv.Atoi(r.PathValue("season"))
	if err != nil || err2 != nil {
		jsonError(w, "bad params", http.StatusBadRequest)
		return
	}
	var m apiMedia
	if err := s.db.QueryRow(`SELECT id, name, type, imdb_id FROM media WHERE id=?`, id).Scan(&m.ID, &m.Name, &m.Type, &m.ImdbID); err != nil {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	files, err := s.fetchFilesFromDB(`SELECT id, path, season, episode, has_subtitle FROM files WHERE media_id=? AND season=? AND has_subtitle=0`, id, season)
	if err != nil {
		jsonError(w, err.Error(), 500)
		return
	}
	jsonOK(w, s.fetchSubtitlesForFiles(files, m, manualRun(r)))
}

func (s *server) handleFetchFile(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		jsonError(w, "bad id", http.StatusBadRequest)
		return
	}
	var f apiFile
	var mediaID int64
	var season, episode sql.NullInt64
	var hasSub int
	err = s.db.QueryRow(`SELECT f.id, f.path, f.season, f.episode, f.has_subtitle, f.media_id FROM files f WHERE f.id=?`, id).
		Scan(&f.ID, &f.Path, &season, &episode, &hasSub, &mediaID)
	if err != nil {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	if season.Valid {
		v := int(season.Int64)
		f.Season = &v
	}
	if episode.Valid {
		v := int(episode.Int64)
		f.Episode = &v
	}
	f.HasSubtitle = hasSub == 1
	f.Name = baseName(f.Path)

	var m apiMedia
	s.db.QueryRow(`SELECT id, name, type, imdb_id FROM media WHERE id=?`, mediaID).Scan(&m.ID, &m.Name, &m.Type, &m.ImdbID)

	jsonOK(w, s.fetchSubtitlesForFiles([]apiFile{f}, m, newActivityRun("manual")))
}

func (s *server) handleSubtitlePreview(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		jsonError(w, "bad id", http.StatusBadRequest)
		return
	}
	var path string
	if err := s.db.QueryRow(`SELECT path FROM files WHERE id=?`, id).Scan(&path); err != nil {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	sp := subtitlePath(path)
	if sp == "" {
		jsonError(w, "no subtitle on disk", http.StatusNotFound)
		return
	}
	data, err := os.ReadFile(sp)
	if err != nil {
		jsonError(w, "read failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Write(data)
}

func (s *server) handleDeleteSubtitle(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		jsonError(w, "bad id", http.StatusBadRequest)
		return
	}
	var path string
	if err := s.db.QueryRow(`SELECT path FROM files WHERE id=?`, id).Scan(&path); err != nil {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	sp := subtitlePath(path)
	if sp == "" {
		jsonError(w, "no subtitle found on disk", http.StatusNotFound)
		return
	}
	if err := os.Remove(sp); err != nil {
		jsonError(w, "delete failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	// Resetting the attempt columns is deliberate: a subtitle the user deleted
	// must never be auto-refetched by the retry sweep — override included.
	s.db.Exec(`UPDATE files SET has_subtitle=0, subtitle_name='', sub_attempts=0, sub_last_attempt='', sub_last_outcome='', sub_retry_at='', sub_deferrals=0 WHERE id=?`, id)
	jsonOK(w, map[string]any{"deleted": baseName(sp)})
}
