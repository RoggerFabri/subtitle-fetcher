package main

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

func TestRetryAfterDeadline(t *testing.T) {
	now := time.Date(2026, 12, 14, 1, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		header string
		wait   time.Duration
	}{
		{" 90 ", 90 * time.Second},
		{now.Add(time.Hour).Format(http.TimeFormat), time.Hour},
		{now.Add(-time.Hour).Format(http.TimeFormat), 3 * time.Second},
		{"", 3 * time.Second},
		{"-1", 3 * time.Second},
		{"18446744073709551615", 3 * time.Second},
		{"invalid", 3 * time.Second},
	} {
		if got := retryAfterDeadline(tc.header, now, 3*time.Second); !got.Equal(now.Add(tc.wait)) {
			t.Errorf("Retry-After %q: deadline %v, want delay %v", tc.header, got, tc.wait)
		}
	}
}

func TestRequestGateSerializesAndSpacesStarts(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var gate requestGate
		start := time.Now()
		release, err := gate.enter(t.Context(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		starts := make(chan time.Time, 2)
		for range 2 {
			go func() {
				leave, err := gate.enter(t.Context(), time.Second)
				if err != nil {
					t.Error(err)
					return
				}
				starts <- time.Now()
				leave()
			}()
		}
		time.Sleep(2 * time.Second) // the first response is still being read
		synctest.Wait()
		if len(starts) != 0 {
			t.Fatal("another request started before the first finished")
		}
		release()
		for _, want := range []time.Duration{2 * time.Second, 3 * time.Second} {
			if elapsed := (<-starts).Sub(start); elapsed != want {
				t.Fatalf("started after %v, want %v", elapsed, want)
			}
		}
	})
}

func TestRequestGateQueuedCooldownAndCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var gate requestGate
		enter := func(ctx context.Context) error {
			release, err := gate.enter(ctx, time.Second)
			if err == nil {
				release()
			}
			return err
		}
		release, err := gate.enter(t.Context(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		result := make(chan error, 1)
		go func() { result <- enter(t.Context()) }()
		synctest.Wait()
		gate.pauseUntil(time.Now().Add(10 * time.Second))
		gate.pauseUntil(time.Now().Add(2 * time.Second))
		release()
		if err := <-result; !errors.Is(err, errProviderCooling) {
			t.Fatalf("queued request ignored cooldown: %v", err)
		}
		time.Sleep(9 * time.Second)
		if !errors.Is(enter(t.Context()), errProviderCooling) {
			t.Fatal("shorter cooldown displaced the original deadline")
		}
		time.Sleep(time.Second)
		if err := enter(t.Context()); err != nil {
			t.Fatalf("still blocked at expiry: %v", err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		go func() { result <- enter(ctx) }()
		synctest.Wait()
		cancel()
		if err := <-result; !errors.Is(err, context.Canceled) {
			t.Fatalf("pacing ignored cancellation: %v", err)
		}
		if err := enter(t.Context()); err != nil {
			t.Fatalf("canceled waiter retained the slot: %v", err)
		}
	})
}
