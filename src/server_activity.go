package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"time"
)

// A run spans all titles in one sweep, auto-scan or browser Fetch queue.
// Capture names at completion: rescans and deleting a subtitle must not
// rewrite the outcome of an earlier search.
type activityRun struct{ id, source string }

func newActivityRun(source string) activityRun {
	return activityRun{rand.Text(), source}
}

func manualRun(r *http.Request) activityRun {
	// The browser fans a bulk fetch out across concurrent media requests.
	if key := r.Header.Get("X-Fetch-Batch"); len(key) == 32 {
		if _, err := hex.DecodeString(key); err == nil {
			return activityRun{key, "bulk"}
		}
	}
	return newActivityRun("manual")
}

type providerAttempt struct {
	Provider string `json:"provider"`
	Outcome  string `json:"outcome"`
}

var errDailyLimit = errors.New("daily limit reached")

// Never persist raw errors: a transport error can include the request URL
// with credentials. Only the provider and a fixed result code leave Go.
func providerFailure(err error) string {
	var network net.Error
	switch {
	case errors.Is(err, errDailyLimit):
		return "quota"
	case errors.As(err, &network) && network.Timeout():
		return "timeout"
	default:
		return "error"
	}
}

func (s *server) recordActivity(run activityRun, m apiMedia, f apiFile, outcome string, attempts []providerAttempt) {
	data, err := json.Marshal(attempts)
	if err == nil {
		_, err = s.db.Exec(`INSERT INTO activity(run,source,at,media_id,media_name,file,season,episode,outcome,attempts)
			VALUES(?,?,?,?,?,?,?,?,?,?)`, run.id, run.source, time.Now().Unix(), m.ID, m.Name,
			baseName(f.Path), f.Season, f.Episode, outcome, string(data))
	}
	// History is observational: a failed insert must not retry a saved file.
	if err != nil {
		fmt.Printf("[activity] could not save result: %v\n", err)
	}
}

type activitySummary struct {
	Run        string `json:"run"`
	Source     string `json:"source"`
	At         int64  `json:"at"`
	MediaID    int64  `json:"media_id"`
	MediaName  string `json:"media_name"`
	Downloaded int    `json:"downloaded"`
	None       int    `json:"none"`
	Errors     int    `json:"error"`
}

type activityFile struct {
	ID        int64             `json:"id"`
	MediaID   int64             `json:"media_id"`
	MediaName string            `json:"media_name"`
	File      string            `json:"file"`
	Season    *int              `json:"season"`
	Episode   *int              `json:"episode"`
	At        int64             `json:"at"`
	Outcome   string            `json:"outcome"`
	Attempts  []providerAttempt `json:"attempts"`
}

// The list needs counts by title, not a transfer of every provider attempt.
func (s *server) handleActivity(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`SELECT run,source,MAX(at),media_id,media_name,
		SUM(outcome='downloaded'),SUM(outcome='none'),SUM(outcome='error')
		FROM activity WHERE at >= unixepoch('now', '-30 days')
		GROUP BY run,media_id,media_name ORDER BY MAX(id) DESC`)
	if err != nil {
		jsonError(w, "Could not load activity", 500)
		return
	}
	defer rows.Close()
	items := []activitySummary{}
	for rows.Next() {
		var a activitySummary
		if err := rows.Scan(&a.Run, &a.Source, &a.At, &a.MediaID, &a.MediaName, &a.Downloaded, &a.None, &a.Errors); err != nil {
			jsonError(w, "Could not read activity", 500)
			return
		}
		items = append(items, a)
	}
	if rows.Err() != nil {
		jsonError(w, "Could not read activity", 500)
		return
	}
	jsonOK(w, items)
}

func (s *server) handleActivityRun(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`SELECT id,media_id,media_name,file,season,episode,at,outcome,attempts
		FROM activity WHERE run=? AND at >= unixepoch('now', '-30 days')
		ORDER BY media_name,season,episode,file,id`, r.PathValue("run"))
	if err != nil {
		jsonError(w, "Could not load run", 500)
		return
	}
	defer rows.Close()
	files := []activityFile{}
	for rows.Next() {
		var f activityFile
		var data []byte
		if err := rows.Scan(&f.ID, &f.MediaID, &f.MediaName, &f.File, &f.Season, &f.Episode, &f.At, &f.Outcome, &data); err != nil || json.Unmarshal(data, &f.Attempts) != nil {
			jsonError(w, "Could not read file results", 500)
			return
		}
		files = append(files, f)
	}
	if rows.Err() != nil {
		jsonError(w, "Could not read file results", 500)
		return
	}
	jsonOK(w, files)
}
