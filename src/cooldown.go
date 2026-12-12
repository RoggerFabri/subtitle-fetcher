package main

import (
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// dailyBlocker records a provider's daily-quota deadline. When a provider answers
// 429 because its DAILY quota is exhausted, later searches skip the HTTP call
// entirely until the deadline: a short retry can never succeed against a limit
// that resets at midnight, and hammering it only slows the whole fetch batch.
// Burst (per-second) 429s do not set a blocker — those keep the retry behavior.
type dailyBlocker struct {
	mu    sync.Mutex
	until time.Time
}

// blocked reports whether the cooldown is in effect at the given time.
func (b *dailyBlocker) blocked(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return now.Before(b.until)
}

// deadline returns the cooldown deadline and whether it is in effect now.
func (b *dailyBlocker) deadline() (time.Time, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.until, time.Now().Before(b.until)
}

// set starts a cooldown until `until`, only ever extending one. It returns true
// when the deadline actually moved, so the caller can log the block once.
func (b *dailyBlocker) set(until time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !until.After(b.until) {
		return false
	}
	b.until = until
	return true
}

var resetAtRe = regexp.MustCompile(`"reset_at"\s*:\s*(\d+)`)

// parseResetAt extracts wyzie's reset_at epoch seconds from a 429 body.
func parseResetAt(body []byte) (time.Time, bool) {
	m := resetAtRe.FindSubmatch(body)
	if m == nil {
		return time.Time{}, false
	}
	secs, err := strconv.ParseInt(string(m[1]), 10, 64)
	if err != nil {
		return time.Time{}, false
	}
	return time.Unix(secs, 0), true
}

// isDailyLimit reports whether a 429 means the daily quota is exhausted, as
// opposed to a per-second burst limit a short retry can clear.
func isDailyLimit(status int, body []byte) bool {
	if status != http.StatusTooManyRequests {
		return false
	}
	if _, ok := parseResetAt(body); ok {
		return true
	}
	return strings.Contains(strings.ToLower(string(body)), "daily")
}

// nextUTCMidnight returns the next 00:00 UTC after now — the conventional daily
// quota reset for providers whose 429 body states no reset time (subdl).
func nextUTCMidnight(now time.Time) time.Time {
	utc := now.UTC()
	return time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, 1)
}

// formatReset renders a cooldown deadline for a log line.
func formatReset(t time.Time) string {
	return t.UTC().Format("2006-01-02 15:04 UTC")
}
