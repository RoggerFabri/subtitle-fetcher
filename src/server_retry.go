package main

import (
	"database/sql"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"time"
)

// Both the queue and the sweep use retryDeadline. The UI never computes backoff.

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
	Deferred  bool    `json:"deferred"` // a real provider deferral, not an explicit re-arm
	NextDue   *string `json:"next_due"` // null when terminal
	Due       bool    `json:"due"`
	Terminal  bool    `json:"terminal"`
}

func (s *server) handleRetryQueue(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`
		SELECT f.id, f.path, f.season, f.episode, f.media_id, f.sub_attempts, f.sub_last_attempt, f.sub_last_outcome, f.sub_retry_at,
		       m.name, m.type
		FROM files f
		JOIN media m ON m.id = f.media_id
		WHERE f.has_subtitle = 0 AND (f.sub_attempts > 0 OR f.sub_retry_at <> '')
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
			it                                         retryQueueItem
			path, last, outcome, retryAt, mname, mtype string
			season, episode                            *int
		)
		if err := rows.Scan(&it.ID, &path, &season, &episode, &it.MediaID, &it.Attempts, &last, &outcome, &retryAt, &mname, &mtype); err != nil {
			jsonError(w, "queue scan failed: "+err.Error(), http.StatusInternalServerError)
			return
		}
		it.File = filepath.Base(path)
		it.Season, it.Episode = season, episode
		it.LastAt, it.Outcome = last, outcome
		it.MediaName, it.MediaType = mname, mtype
		if next, ok := retryDeadline(last, it.Attempts, retryAt); ok {
			formatted := next.UTC().Format(time.RFC3339)
			it.NextDue = &formatted
			it.Due = !now.Before(next)
			if retryAt != "" && outcome == "error" {
				_, it.Deferred = parseRetryOverride(retryAt)
			}
		} else {
			if _, err := time.Parse(time.RFC3339, last); err != nil || it.Attempts < 6 {
				continue
			}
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
	var last, retryAt string
	err = s.db.QueryRow(`SELECT sub_attempts, sub_last_attempt, sub_retry_at FROM files WHERE id=?`, id).Scan(&previous, &last, &retryAt)
	if err == sql.ErrNoRows {
		jsonError(w, "file not found", http.StatusNotFound)
		return
	}
	if err != nil {
		jsonError(w, "file lookup failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	// Queueing isn't a search. Only a stopped file needs its counter changed.
	// A provider deferral can change the deadline without changing the count.
	attempts := min(previous, 5)
	err = s.db.QueryRow(`UPDATE files SET sub_attempts=?, sub_last_outcome='', sub_retry_at=?, sub_deferrals=0
		WHERE id=? AND has_subtitle=0 AND sub_attempts=? AND sub_last_attempt=? AND sub_retry_at=?
		RETURNING sub_attempts`,
		attempts, time.Now().UTC().Format(time.RFC3339), id, previous, last, retryAt).Scan(&attempts)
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
