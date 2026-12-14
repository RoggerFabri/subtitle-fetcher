package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

type downloadRecoveryTransport func(*http.Request) (*http.Response, error)

func (f downloadRecoveryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func downloadRecoveryProvider(transport downloadRecoveryTransport) *openSubtitlesProvider {
	p := &openSubtitlesProvider{}
	p.cl = &client{
		hc: &http.Client{Transport: transport}, base: "https://api.test",
		apiKey: "private-key", username: "private-user", password: "private-password", token: "old-token",
		blocker: &p.blocker,
	}
	return p
}

const (
	recoverySignedLink = "https://transfer.test/file?signature=private-signature"
	recoveryLinkJSON   = `{"link":"` + recoverySignedLink + `"}`
	recoverySubtitle   = "1\n00:00:01,000 --> 00:00:02,000\nSome text.\n"
)

func downloadRecoveryResponse(status int, retryAfter, body string) *http.Response {
	header := make(http.Header)
	if retryAfter != "" {
		header.Set("Retry-After", retryAfter)
	}
	return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body))}
}

func TestOpenSubtitlesDownloadLinkCooldown(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		header string
		delay  time.Duration
	}{
		{"burst 429 uses seconds", http.StatusTooManyRequests, "24", 24 * time.Second},
		{"503 uses HTTP date", http.StatusServiceUnavailable, "Sat, 01 Jan 2000 00:00:15 GMT", 15 * time.Second},
		{"502 without header uses fallback", http.StatusBadGateway, "", 10 * time.Second},
		{"504 with invalid header uses fallback", http.StatusGatewayTimeout, "invalid", 10 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			video := filepath.Join(t.TempDir(), "video.mkv")
			synctest.Test(t, func(t *testing.T) {
				started := time.Now()
				posts := 0
				p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
					switch req.Method + " " + req.URL.String() {
					case "POST https://api.test/download":
						posts++
						if posts == 1 {
							return downloadRecoveryResponse(tc.status, tc.header, "private-provider-body"), nil
						}
						return downloadRecoveryResponse(http.StatusOK, "", recoveryLinkJSON), nil
					case "GET " + recoverySignedLink:
						return downloadRecoveryResponse(http.StatusOK, "", recoverySubtitle), nil
					default:
						return nil, errors.New("unexpected request")
					}
				})

				_, err := p.DownloadCandidate("12", video)
				if !errors.Is(err, errProviderCooling) || errors.Is(err, errDailyLimit) || posts != 1 {
					t.Fatalf("initial download: err=%v, POST count=%d; want one transient failure", err, posts)
				}
				if !strings.Contains(err.Error(), "request-link") || strings.Contains(err.Error(), "private-provider-body") {
					t.Fatalf("request-link error must identify its stage without the response body: %v", err)
				}
				until, active := p.transientDeadlineAt(time.Now())
				if !active || !until.Equal(started.Add(tc.delay)) {
					t.Fatalf("cooldown is (%v, %v); want expiry at %v", until, active, started.Add(tc.delay))
				}
				time.Sleep(tc.delay - time.Second)
				if _, err := p.DownloadCandidate("12", video); !errors.Is(err, errProviderCooling) || posts != 1 {
					t.Fatalf("during cooldown: err=%v, POST count=%d", err, posts)
				}
				time.Sleep(time.Second)
				if got, err := p.DownloadCandidate("12", video); err != nil || got != "video.srt" || posts != 2 {
					t.Fatalf("after cooldown: name=%q, err=%v, POST count=%d", got, err, posts)
				}
			})
		})
	}
}

func TestOpenSubtitlesDailyDownload429DoesNotRetry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reset := time.Now().Add(2 * time.Hour)
		posts := 0
		p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
			posts++
			return downloadRecoveryResponse(http.StatusTooManyRequests, "3", fmt.Sprintf(`{"error":"daily_limit","reset_at":%d}`, reset.Unix())), nil
		})
		for range 2 {
			if _, err := p.DownloadCandidate("12", "video.mkv"); !errors.Is(err, errDailyLimit) {
				t.Fatalf("err=%v; want daily quota", err)
			}
		}
		if until, active := p.quotaDeadlineAt(time.Now()); !active || !until.Equal(reset) || posts != 1 {
			t.Fatalf("daily cooldown is (%v, %v), POST count=%d; want %v on first response", until, active, posts, reset)
		}
		if _, active := p.transientDeadlineAt(time.Now()); active {
			t.Fatal("daily quota was also reported as a transient cooldown")
		}
	})
}

func TestOpenSubtitlesConcurrentDownloadsShareTransferCooldown(t *testing.T) {
	video := filepath.Join(t.TempDir(), "video.mkv")
	synctest.Test(t, func(t *testing.T) {
		transferStarted := make(chan struct{})
		transferFinish := make(chan struct{})
		done := make(chan error, 6)
		var posts, gets atomic.Int32
		p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
			switch req.Method + " " + req.URL.String() {
			case "POST https://api.test/download":
				posts.Add(1)
				return downloadRecoveryResponse(http.StatusOK, "", recoveryLinkJSON), nil
			case "GET " + recoverySignedLink:
				if gets.Add(1) == 1 {
					close(transferStarted)
					<-transferFinish
					return downloadRecoveryResponse(http.StatusTooManyRequests, "30", `{"error":"busy","message":"private-provider-body"}`), nil
				}
				return downloadRecoveryResponse(http.StatusOK, "", recoverySubtitle), nil
			default:
				return nil, errors.New("unexpected request")
			}
		})
		call := func() {
			_, err := p.DownloadCandidate("12", video)
			done <- err
		}
		go call()
		<-transferStarted
		for range 5 {
			go call()
		}
		synctest.Wait()
		// Release the held request before any fatal assertion.
		beforePosts, beforeGets := posts.Load(), gets.Load()
		close(transferFinish)
		for range 6 {
			if err := <-done; !errors.Is(err, errProviderCooling) || errors.Is(err, errDailyLimit) {
				t.Errorf("concurrent caller: err=%v, want transient cooldown", err)
			}
		}
		if beforePosts != 1 || beforeGets != 1 || posts.Load() != 1 || gets.Load() != 1 {
			t.Fatalf("got %d POSTs and %d GETs before the 429; %d POSTs and %d GETs total; want only the first download attempted", beforePosts, beforeGets, posts.Load(), gets.Load())
		}
		if _, err := os.Stat(filepath.Join(filepath.Dir(video), "video.srt")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("failed transfer left a subtitle: %v", err)
		}
		time.Sleep(30 * time.Second)
		if _, err := p.DownloadCandidate("12", video); err != nil {
			t.Fatalf("download after transfer cooldown: %v", err)
		}
	})
}

func TestOpenSubtitlesDownloadReauthAndSignedTransferRetry(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		var calls []string
		p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
			call := req.Method + " " + req.URL.Path
			calls = append(calls, call)
			switch call {
			case "POST /download":
				switch req.Header.Get("Authorization") {
				case "Bearer old-token":
					return downloadRecoveryResponse(http.StatusUnauthorized, "", "expired"), nil
				case "Bearer renewed-token":
					return downloadRecoveryResponse(http.StatusOK, "", recoveryLinkJSON), nil
				}
			case "POST /login":
				return downloadRecoveryResponse(http.StatusOK, "", `{"token":"renewed-token"}`), nil
			case "GET /file":
				if req.URL.String() != recoverySignedLink || req.Header.Get("Authorization") != "" || req.Header.Get("Api-Key") != "" {
					return nil, errors.New("transfer did not use only the signed URL")
				}
				if time.Now().Equal(start) {
					return downloadRecoveryResponse(http.StatusServiceUnavailable, "2", "private-provider-body"), nil
				}
				return downloadRecoveryResponse(http.StatusOK, "", recoverySubtitle), nil
			}
			return nil, errors.New("unexpected request")
		})
		name, err := p.DownloadCandidate("12", filepath.Join(dir, "video.mkv"))
		if err != nil || name != "video.srt" {
			t.Fatalf("download after reauth and transfer retry: name=%q, err=%v", name, err)
		}
		if got := strings.Join(calls, ", "); got != "POST /download, POST /login, POST /download, GET /file, GET /file" {
			t.Fatalf("requests: %s; want reauth followed by retry of the signed GET only", got)
		}
		if elapsed := time.Since(start); elapsed != 2*time.Second {
			t.Fatalf("signed GET retried after %v; want 2s", elapsed)
		}
		if data, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(data) != recoverySubtitle {
			t.Fatalf("saved subtitle = %q, err=%v", data, err)
		}
	})
}

func TestOpenSubtitlesSignedTransferRetryExhaustion(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		posts, gets := 0, 0
		p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
			if req.Method == "POST" {
				posts++
				return downloadRecoveryResponse(http.StatusOK, "", recoveryLinkJSON), nil
			}
			gets++
			return downloadRecoveryResponse(http.StatusServiceUnavailable, "", "private-provider-body"), nil
		})
		_, err := p.DownloadCandidate("12", "video.mkv")
		if !errors.Is(err, errProviderCooling) || posts != 1 || gets != 2 || time.Since(start) != 10*time.Second {
			t.Fatalf("failed transfer: err=%v, POST count=%d, GET count=%d, elapsed=%v; want one GET retry after 10s", err, posts, gets, time.Since(start))
		}
		if until, active := p.transientDeadlineAt(time.Now()); !active || !until.Equal(start.Add(20*time.Second)) {
			t.Fatalf("final transfer failure did not renew the cooldown: until=%v, active=%v", until, active)
		}
	})
}

func TestOpenSubtitlesSignedTransferRetryCancels(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		gets := 0
		p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
			if req.Method == "POST" {
				return downloadRecoveryResponse(http.StatusOK, "", recoveryLinkJSON), nil
			}
			gets++
			return downloadRecoveryResponse(http.StatusServiceUnavailable, "", ""), nil
		})
		p.ctx = ctx
		done := make(chan error, 1)
		go func() {
			_, err := p.DownloadCandidate("12", "video.mkv")
			done <- err
		}()
		synctest.Wait()
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) || !errors.Is(err, errProviderCooling) || gets != 1 {
			t.Fatalf("canceled transfer: err=%v, GET count=%d; want cancellation and one transfer attempt", err, gets)
		}
	})
}

func TestOpenSubtitlesDownloadReauthErrorIsSafe(t *testing.T) {
	p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/login" {
			return downloadRecoveryResponse(http.StatusForbidden, "", "private-provider-body"), nil
		}
		return downloadRecoveryResponse(http.StatusUnauthorized, "", ""), nil
	})
	_, err := p.DownloadCandidate("12", "video.mkv")
	if err == nil || !strings.Contains(err.Error(), "request-link") || strings.Contains(err.Error(), "private-provider-body") {
		t.Fatalf("reauth error must identify its stage without private details: %v", err)
	}
}

func TestOpenSubtitlesSignedTransferErrorsAreSafe(t *testing.T) {
	for _, tc := range []struct {
		name    string
		err     error
		outcome string
	}{
		{"transport", errors.New("private-transport-error"), "error"},
		{"timeout", context.DeadlineExceeded, "timeout"},
		{"HTTP body", nil, "error"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := downloadRecoveryProvider(func(req *http.Request) (*http.Response, error) {
				if req.Method == "POST" {
					return downloadRecoveryResponse(http.StatusOK, "", recoveryLinkJSON), nil
				}
				if tc.err != nil {
					return nil, tc.err
				}
				return downloadRecoveryResponse(http.StatusForbidden, "", "private-provider-body"), nil
			})
			_, err := p.DownloadCandidate("12", filepath.Join(t.TempDir(), "video.mkv"))
			if err == nil || !strings.Contains(err.Error(), "transfer") || strings.Contains(err.Error(), "private-") {
				t.Fatalf("transfer error must identify its stage without private details: %v", err)
			}
			if got := providerFailure(err); got != tc.outcome {
				t.Fatalf("safe error outcome=%q, want %q", got, tc.outcome)
			}
		})
	}
}
