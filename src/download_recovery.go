package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"
)

const (
	osRequestLink = "request-link"
	osTransfer    = "transfer"
)

func (p *openSubtitlesProvider) transientDeadlineAt(now time.Time) (time.Time, bool) {
	p.mu.Lock()
	cl := p.cl
	p.mu.Unlock()
	if cl == nil {
		return time.Time{}, false
	}
	return cl.downloadGate.deadlineAt(now)
}

// downloadQuota is the allowance stated by the last /download reply.
type downloadQuota struct {
	allowed, remaining int
	reset              time.Time
}

// downloadsLeft reports how many downloads OpenSubtitles still allows today,
// and false until a download has revealed the allowance.
func (p *openSubtitlesProvider) downloadsLeft(now time.Time) (int, bool) {
	if p.blocker.blocked(now) {
		return 0, true
	}
	p.mu.Lock()
	cl := p.cl
	p.mu.Unlock()
	if cl == nil {
		return 0, false
	}
	cl.mu.Lock()
	defer cl.mu.Unlock()
	if !now.Before(cl.quota.reset) {
		return cl.quota.allowed, cl.quota.allowed > 0
	}
	return cl.quota.remaining, true
}

func (c *client) download(ctx context.Context, fileID int, blocker *dailyBlocker) ([]byte, error) {
	if c.blocker != nil {
		blocker = c.blocker
	}
	if blocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}
	// Keep the gate until transfer completes: callers must not buy another
	// link before learning whether the current transfer opened a cooldown.
	release, err := c.downloadGate.enter(ctx, 0)
	if err != nil {
		return nil, err
	}
	defer release()
	if blocker.blocked(time.Now()) {
		return nil, errDailyLimit
	}

	if c.hc.Timeout <= 0 {
		// Clients supplied without an HTTP timeout must still bound the attempt.
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, osHTTPTimeout)
		defer cancel()
	}
	link, err := c.requestDownload(ctx, fileID, blocker)
	if err != nil {
		return nil, err
	}
	return c.transferDownload(ctx, link)
}

func (c *client) requestDownload(ctx context.Context, fileID int, blocker *dailyBlocker) (string, error) {
	doReq := func() (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/download", jsonBody(map[string]int{"file_id": fileID}))
		if err != nil {
			return nil, err
		}
		return c.do(req)
	}

	resp, err := doReq()
	if err != nil {
		return "", safeOpenSubtitlesError(osRequestLink, "request failed", err)
	}
	if resp.StatusCode == http.StatusUnauthorized {
		resp.Body.Close()
		if err := c.loginContext(ctx); err != nil {
			return "", fmt.Errorf("opensubtitles %s re-login failed: %w", osRequestLink, err)
		}
		resp, err = doReq()
		if err != nil {
			return "", safeOpenSubtitlesError(osRequestLink, "request failed", err)
		}
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotAcceptable || resp.StatusCode == http.StatusTooManyRequests {
		// Classify quota before cooling off or replaying anything. The body
		// is for classification only; it may contain private provider details.
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		if bytes.Contains(data, []byte("Invalid file_id")) {
			// Also a 406, but about this one file, not the quota.
			return "", fmt.Errorf("opensubtitles %s: invalid file id", osRequestLink)
		}
		if resp.StatusCode == http.StatusNotAcceptable || isDailyLimit(resp.StatusCode, data) {
			until := resetDeadline(data, time.Now())
			if blocker.set(until) {
				fmt.Printf("[opensubtitles] daily limit reached — skipping until %s\n", formatReset(until))
			}
			return "", errDailyLimit
		}
	}
	if retryable(resp.StatusCode) {
		// This POST may consume quota. Publish the transient cooldown and let
		// scheduling resume after it, instead of automatically replaying it.
		_, err := c.pauseDownload(osRequestLink, resp)
		return "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("opensubtitles %s returned HTTP %d", osRequestLink, resp.StatusCode)
	}

	var result struct {
		Link      string `json:"link"`
		Requests  int    `json:"requests"`
		Remaining *int   `json:"remaining"`
		Reset     string `json:"reset_time_utc"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return "", safeOpenSubtitlesError(osRequestLink, "invalid link response", err)
	}
	if result.Remaining != nil {
		reset, err := time.Parse(time.RFC3339, result.Reset)
		if err != nil {
			reset = nextUTCMidnight(time.Now())
		}
		c.mu.Lock()
		c.quota = downloadQuota{result.Requests + *result.Remaining, *result.Remaining, reset}
		c.mu.Unlock()
	}
	if result.Link == "" {
		return "", fmt.Errorf("opensubtitles %s response did not contain a link", osRequestLink)
	}
	return result.Link, nil
}

func (c *client) transferDownload(ctx context.Context, link string) ([]byte, error) {
	for retried := false; ; retried = true {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
		if err != nil {
			return nil, safeOpenSubtitlesError(osTransfer, "invalid signed link", err)
		}
		// Do not send API credentials to the server hosting the signed file.
		resp, err := c.hc.Do(req)
		if err != nil {
			return nil, safeOpenSubtitlesError(osTransfer, "request failed", err)
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			data, err := io.ReadAll(resp.Body)
			resp.Body.Close()
			if err != nil {
				return nil, safeOpenSubtitlesError(osTransfer, "read failed", err)
			}
			return data, nil
		}
		resp.Body.Close()
		if !retryable(resp.StatusCode) {
			return nil, fmt.Errorf("opensubtitles %s returned HTTP %d", osTransfer, resp.StatusCode)
		}

		until, err := c.pauseDownload(osTransfer, resp)
		wait := time.Until(until)
		if retried || wait > osRetryDelay {
			return nil, err
		}
		// Retry only a short pause, and reuse the exact same signed URL.
		if waitErr := waitOpenSubtitlesRetry(ctx, wait); waitErr != nil {
			return nil, fmt.Errorf("%w: %w", err, waitErr)
		}
	}
}

func (c *client) pauseDownload(stage string, resp *http.Response) (time.Time, error) {
	until := retryAfterDeadline(resp.Header.Get("Retry-After"), time.Now(), osRetryDelay)
	c.downloadGate.pauseUntil(until)
	fmt.Printf("[opensubtitles] %s returned HTTP %d — cooling until %s\n", stage, resp.StatusCode, until.UTC().Format(time.RFC3339))
	return until, fmt.Errorf("opensubtitles %s returned HTTP %d: %w", stage, resp.StatusCode, errProviderCooling)
}

func safeOpenSubtitlesError(stage, operation string, err error) error {
	// In particular, net/http errors can contain the signed URL verbatim.
	// Preserve classifications without wrapping an unsanitized source error.
	var network net.Error
	switch {
	case errors.Is(err, context.Canceled):
		return fmt.Errorf("opensubtitles %s %s: %w", stage, operation, context.Canceled)
	case errors.As(err, &network) && network.Timeout():
		return fmt.Errorf("opensubtitles %s %s: %w", stage, operation, context.DeadlineExceeded)
	default:
		return fmt.Errorf("opensubtitles %s %s", stage, operation)
	}
}

func waitOpenSubtitlesRetry(ctx context.Context, delay time.Duration) error {
	if delay <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-ctx.Done():
	}
	return ctx.Err()
}
