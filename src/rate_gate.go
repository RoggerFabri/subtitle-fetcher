package main

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

var errProviderCooling = errors.New("provider temporarily unavailable; try again after cooldown")

type transientBlocker interface {
	transientDeadlineAt(now time.Time) (time.Time, bool)
}

// Retry-After accepts both seconds and an absolute HTTP date. Don't let a
// malformed or overflowing delay bypass the provider's normal recovery time.
func retryAfterDeadline(value string, now time.Time, fallback time.Duration) time.Time {
	value = strings.TrimSpace(value)
	if seconds, err := strconv.ParseUint(value, 10, 64); err == nil && seconds <= uint64((1<<63-1)/time.Second) {
		return now.Add(time.Duration(seconds) * time.Second)
	}
	if until, err := http.ParseTime(value); err == nil && until.After(now) {
		return until
	}
	return now.Add(fallback)
}

// One gate per endpoint on the cached provider. A slot spans the response
// body, so queued requests see any cooldown before they can go on the wire.
// Normal pacing waits; a provider outage returns immediately for failover.
type requestGate struct {
	once      sync.Once
	slot      chan struct{}
	lastStart time.Time // protected by slot
	pause     dailyBlocker
}

func (g *requestGate) enter(ctx context.Context, spacing time.Duration) (func(), error) {
	g.once.Do(func() { g.slot = make(chan struct{}, 1) })
	select {
	case g.slot <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	release := func() { <-g.slot }
	if g.pause.blocked(time.Now()) {
		release()
		return nil, errProviderCooling
	}
	if wait := time.Until(g.lastStart.Add(spacing)); wait > 0 {
		select {
		case <-time.After(wait):
		case <-ctx.Done():
			release()
			return nil, ctx.Err()
		}
	}
	if err := ctx.Err(); err != nil {
		release()
		return nil, err
	}
	g.lastStart = time.Now()
	return release, nil
}

func (g *requestGate) pauseUntil(until time.Time) { g.pause.set(until) }

func (g *requestGate) deadlineAt(now time.Time) (time.Time, bool) {
	return g.pause.deadlineAt(now)
}
