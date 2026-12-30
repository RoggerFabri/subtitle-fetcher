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
// Burst limits use a separate deadline on the endpoint's request gate.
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
	return b.deadlineAt(time.Now())
}

// deadlineAt returns the cooldown deadline and whether it is in effect at now.
func (b *dailyBlocker) deadlineAt(now time.Time) (time.Time, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.until, now.Before(b.until)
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

// resetDeadline picks the cooldown deadline from a provider's response body:
// the supplied reset_at when it is still in the future, otherwise the next UTC
// midnight. A stale (already past) reset_at must not leave the blocker inert.
func resetDeadline(body []byte, now time.Time) time.Time {
	if t, ok := parseResetAt(body); ok && t.After(now) {
		return t
	}
	return nextUTCMidnight(now)
}

// quotaBlocker is implemented by providers that track a daily-quota deadline.
// It is optional so the subtitleProvider interface stays unchanged.
type quotaBlocker interface {
	quotaDeadlineAt(now time.Time) (time.Time, bool)
}

// quotaDeadline reports when a provider's daily quota is expected to be
// available again: its active cooldown deadline, or the next UTC midnight when
// the provider tracks no active cooldown. Callers should invoke it only for
// quota outcomes, never to decide whether to search.
func quotaDeadline(p subtitleProvider, now time.Time) time.Time {
	if q, ok := p.(quotaBlocker); ok {
		if until, active := q.quotaDeadlineAt(now); active {
			return until
		}
	}
	return nextUTCMidnight(now)
}

func (p *subdlProvider) quotaDeadlineAt(now time.Time) (time.Time, bool) {
	if until, active := p.blocker.deadlineAt(now); active {
		return until, true
	}
	return p.downloadBlocker.deadlineAt(now)
}

func (p *wyzieProvider) quotaDeadlineAt(now time.Time) (time.Time, bool) {
	return p.blocker.deadlineAt(now)
}

func (p *openSubtitlesProvider) quotaDeadlineAt(now time.Time) (time.Time, bool) {
	return p.blocker.deadlineAt(now)
}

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
