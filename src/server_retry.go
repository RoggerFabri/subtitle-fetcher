package main

import (
	"database/sql"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"time"
)

// The Retry tab's data: the queue as the sweep sees it. next_due/due/terminal
// are computed here with retryBackoff/retryDue so the UI never reimplements
// the backoff table.

type retryQueueItem struct {
	ID        int64   `json:"id"`
	MediaID   int64   `json:"media_id"`
	MediaName string  `json:"media_name"`
	MediaType string  `json:"media_type"`
	File      string  `json:"file"`
	Season    *int    `json:"season"`
	Episode   *int    `json:"episode"`
	Attempts  int     `json:"attempts"`
	LastAt    string  `json:"last_attempt"`
	Outcome   string  `json:"outcome"`
	NextDue   *string `json:"next_due"` // null when terminal
	Due       bool    `json:"due"`
	Terminal  bool    `json:"terminal"`
}

func (s *server) handleRetryQueue(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`
		SELECT f.id, f.path, f.season, f.episode, f.media_id, f.sub_attempts, f.sub_last_attempt, f.sub_last_outcome,
		       m.name, m.type
		FROM files f
		JOIN media m ON m.id = f.media_id
		WHERE f.has_subtitle = 0 AND f.sub_attempts > 0
	`)
	if err != nil {
		jsonError(w, "queue query failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	now := time.Now()
	items := []retryQueueItem{}
	for rows.Next() {
		var (
			it                                retryQueueItem
			path, last, outcome, mname, mtype string
			season, episode                   *int
		)
		if err := rows.Scan(&it.ID, &path, &season, &episode, &it.MediaID, &it.Attempts, &last, &outcome, &mname, &mtype); err != nil {
			jsonError(w, "queue scan failed: "+err.Error(), http.StatusInternalServerError)
			return
		}
		ts, err := time.Parse(time.RFC3339, last)
		if err != nil {
			continue // corrupt row: never show what the sweep can't read
		}
		it.File = filepath.Base(path)
		it.Season, it.Episode = season, episode
		it.LastAt, it.Outcome = last, outcome
		it.MediaName, it.MediaType = mname, mtype
		if d, ok := retryBackoff(it.Attempts); ok {
			due := ts.Add(d)
			formatted := due.UTC().Format(time.RFC3339)
			it.NextDue = &formatted
			it.Due = retryDue(ts, it.Attempts, now)
		} else {
			it.Terminal = true
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		jsonError(w, "queue error: "+err.Error(), http.StatusInternalServerError)
		return
	}

	sort.SliceStable(items, func(i, j int) bool {
		ti, tj := items[i].NextDue, items[j].NextDue
		if ti == nil || tj == nil { // terminal last
			return ti != nil && tj == nil
		}
		return *ti < *tj
	})
	jsonOK(w, map[string]any{"items": items})
}

func (s *server) handleRearmFile(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		jsonError(w, "bad id", http.StatusBadRequest)
		return
	}
	var previous int
	err = s.db.QueryRow(`SELECT sub_attempts FROM files WHERE id=?`, id).Scan(&previous)
	if err == sql.ErrNoRows {
		jsonError(w, "file not found", http.StatusNotFound)
		return
	}
	if err != nil {
		jsonError(w, "file lookup failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	// One more attempt, due at the next sweep: push last_attempt past the due
	// line for the current count; terminal files drop to 5 so they get exactly
	// one more chance before going terminal again. A never-attempted row (0)
	// becomes 1 — the sweep's prefilter requires attempts > 0.
	attempts := min(max(previous, 1), 5)
	d, _ := retryBackoff(attempts)
	// Don't overwrite a fetch that completed while we computed the backoff.
	err = s.db.QueryRow(`UPDATE files SET sub_attempts=?, sub_last_attempt=?, sub_last_outcome=''
		WHERE id=? AND has_subtitle=0 AND sub_attempts=? RETURNING sub_attempts`,
		attempts, time.Now().Add(-d-time.Minute).UTC().Format(time.RFC3339), id, previous).Scan(&attempts)
	if err == sql.ErrNoRows {
		jsonError(w, "The file changed or already has a subtitle. Refresh the queue.", http.StatusConflict)
		return
	}
	if err != nil {
		jsonError(w, "rearm failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	jsonOK(w, map[string]any{"ok": true, "attempts": attempts})
}
