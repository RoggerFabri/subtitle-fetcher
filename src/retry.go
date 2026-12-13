package main

import (
	"fmt"
	"path/filepath"
	"time"
)

// The retry queue (docs/superpowers/specs/2026-12-12-retry-queue-design.md):
// the hourly auto-scan only queues brand-new files, so previously failed
// fetches are retried here with an escalating backoff — 24h, 72h, 7d, 14d,
// 30d — and go terminal after 5 attempts (a manual subtitle delete re-arms).

func retryBackoff(attempts int) (time.Duration, bool) {
	switch attempts {
	case 1:
		return 24 * time.Hour, true
	case 2:
		return 72 * time.Hour, true
	case 3:
		return 168 * time.Hour, true
	case 4:
		return 336 * time.Hour, true
	case 5:
		return 720 * time.Hour, true
	}
	return 0, false
}

func retryDue(last time.Time, attempts int, now time.Time) bool {
	d, ok := retryBackoff(attempts)
	return ok && !now.Before(last.Add(d))
}

// sweepRetryable refetches files whose last attempt failed at least one
// backoff step ago. The SQL prefilter (sub_last_attempt is fixed-format
// RFC3339 UTC) keeps the candidate set small; retryDue decides exactly.
func (s *server) sweepRetryable(now time.Time) {
	cutoff := now.Add(-24 * time.Hour).UTC().Format(time.RFC3339)
	rows, err := s.db.Query(`
		SELECT f.id, f.path, f.season, f.episode, f.media_id, f.sub_attempts, f.sub_last_attempt,
		       m.id, m.name, m.type, COALESCE(m.imdb_id, '')
		FROM files f
		JOIN media m ON m.id = f.media_id
		WHERE f.has_subtitle = 0 AND f.sub_attempts > 0 AND f.sub_last_attempt <> '' AND f.sub_last_attempt < ?
	`, cutoff)
	if err != nil {
		fmt.Printf("[retry] DB query error: %v\n", err)
		return
	}

	var mediaOrder []int64
	byMedia := map[int64][]apiFile{}
	medias := map[int64]apiMedia{}
	due := 0

	for rows.Next() {
		var (
			fid                 int64
			path                string
			season, episode     *int
			mediaID             int64
			attempts            int
			lastStr             string
			mID                 int64
			mName, mType, mImdb string
		)
		if err := rows.Scan(&fid, &path, &season, &episode, &mediaID, &attempts, &lastStr,
			&mID, &mName, &mType, &mImdb); err != nil {
			rows.Close()
			fmt.Printf("[retry] DB scan error: %v\n", err)
			return
		}
		last, err := time.Parse(time.RFC3339, lastStr)
		if err != nil || !retryDue(last, attempts, now) {
			continue
		}
		if _, ok := byMedia[mediaID]; !ok {
			mediaOrder = append(mediaOrder, mediaID)
			medias[mediaID] = apiMedia{ID: mID, Name: mName, Type: mType, ImdbID: mImdb}
		}
		byMedia[mediaID] = append(byMedia[mediaID], apiFile{
			ID: fid, Path: path, Name: filepath.Base(path),
			Season: season, Episode: episode, HasSubtitle: false,
		})
		due++
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		fmt.Printf("[retry] DB error: %v\n", err)
		return
	}

	if due == 0 {
		return
	}
	run := newActivityRun("retry")
	for _, mediaID := range mediaOrder {
		if s.ctx.Err() != nil {
			break
		}
		s.fetchSubtitlesForFiles(byMedia[mediaID], medias[mediaID], run)
	}
	fmt.Printf("[retry] %d file(s) due across %d media\n", due, len(byMedia))
}
