package main

import (
	"fmt"
	"path/filepath"
	"time"
)

// The retry queue (docs/superpowers/specs/2026-12-12-retry-queue-design.md):
// the hourly auto-scan only queues brand-new files, so previously failed
// fetches are retried here with an escalating backoff — 24h, 72h, 7d, 14d,
// 30d — and stop after six attempts: completed searches without a match, or
// a failed check after deferralsBeforeAttempt deferrals in a row.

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

// Deferral overrides (files.sub_retry_at): when the providers were merely
// unavailable — daily quota, timeout, 5xx, or every provider skipping for a
// missing identifier — the check earns no strike and the file comes back at
// the override instead of on the backoff schedule. The transient delay backs
// off after a consecutive deferral so a batch of blocked providers is not
// hammered every hour forever.
const (
	deferTransient = time.Hour      // first transient provider failure
	deferRepeat    = 6 * time.Hour  // consecutive deferrals
	deferMissingID = 24 * time.Hour // only skipped providers (missing identifier)
)

// deferralsBeforeAttempt: after this many deferrals in a row the next failed
// check spends an attempt, so a provider that never recovers cannot keep a
// file off the backoff schedule (and spending its quota) forever.
const deferralsBeforeAttempt = 4

// parseRetryOverride reads a persisted sub_retry_at override. Empty or corrupt
// means no override: the row stays on the classic backoff schedule.
func parseRetryOverride(s string) (time.Time, bool) {
	if s == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}, false
	}
	return t.UTC(), true
}

// retryDeadline returns when a queued file should next be checked, and whether
// a schedule exists at all. A persisted override — a provider deferral or an
// explicit re-arm — wins over the backoff table and applies even at 0 attempts;
// the file is due once now reaches that moment (inclusive). Without an override
// the escalating backoff applies, and corrupt or empty timestamps schedule
// nothing. Shared by the queue API and the sweep so they never disagree.
func retryDeadline(lastStr string, attempts int, retryAt string) (time.Time, bool) {
	if attempts >= 6 {
		return time.Time{}, false
	}
	if t, ok := parseRetryOverride(retryAt); ok {
		return t, true
	}
	last, err := time.Parse(time.RFC3339, lastStr)
	if err != nil {
		return time.Time{}, false
	}
	d, ok := retryBackoff(attempts)
	if !ok {
		return time.Time{}, false
	}
	return last.Add(d), true
}

// sweepRetryable refetches files whose persisted deferral (sub_retry_at) has
// come due, or whose last attempt failed at least one backoff step ago. The
// SQL prefilter keeps the candidate set small — overrides bypass the 24 h
// prefilter entirely — and retryDeadline decides exactly.
func (s *server) sweepRetryable(now time.Time) {
	nowStr := now.UTC().Format(time.RFC3339)
	cutoff := now.Add(-24 * time.Hour).UTC().Format(time.RFC3339)
	rows, err := s.db.Query(`
		SELECT f.id, f.path, f.season, f.episode, f.media_id, f.sub_attempts, f.sub_last_attempt, f.sub_retry_at,
		       m.id, m.name, m.type, COALESCE(m.imdb_id, '')
		FROM files f
		JOIN media m ON m.id = f.media_id
		WHERE f.has_subtitle = 0 AND (
			(f.sub_retry_at <> '' AND f.sub_retry_at <= ?)
			OR (f.sub_attempts BETWEEN 1 AND 5 AND f.sub_last_attempt <> '' AND f.sub_last_attempt <= ?)
		)
	`, nowStr, cutoff)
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
			lastStr, retryAt    string
			mID                 int64
			mName, mType, mImdb string
		)
		if err := rows.Scan(&fid, &path, &season, &episode, &mediaID, &attempts, &lastStr, &retryAt,
			&mID, &mName, &mType, &mImdb); err != nil {
			rows.Close()
			fmt.Printf("[retry] DB scan error: %v\n", err)
			return
		}
		next, ok := retryDeadline(lastStr, attempts, retryAt)
		if !ok || now.Before(next) {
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
