package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"sync"
)

// SubtitleCandidate is one search result returned by SearchSubtitles.
type SubtitleCandidate struct {
	Provider  string `json:"provider"`
	Language  string `json:"language"`  // ISO 639-1 code, e.g. "en"
	Name      string `json:"name"`      // release name
	Downloads int    `json:"downloads"` // 0 if unknown
	Format    string `json:"format"`    // "srt", "ass", etc.
	Token     string `json:"token"`     // opaque download handle: "provider:handle"
}

// subtitleProvider is implemented by every subtitle source.
type subtitleProvider interface {
	Name() string
	Open() error // login / init — no-op for providers without auth
	Close()      // logout / cleanup
	// A failed fetch reports none, quota, timeout, skipped or error.
	FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string)
	// SearchSubtitles returns all candidates without downloading.
	SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error)
	// DownloadCandidate downloads the subtitle identified by handle and saves it next to videoPath.
	// Returns the saved filename.
	DownloadCandidate(handle, videoPath string) (string, error)
}

// fetchWithProviders tries each provider in order, stopping at first success.
// The outcome is "error" when any provider erred, else "none".
func fetchWithProviders(videoPath, show string, keywords []string, imdbID, mediaType string, providers []subtitleProvider, printMu *sync.Mutex, trace *[]providerAttempt) (bool, string) {
	sawError, searched := false, false
	for _, p := range providers {
		ok, outcome := p.FetchSubtitle(videoPath, show, keywords, imdbID, mediaType, printMu)
		if ok {
			outcome = "downloaded"
		}
		if trace != nil {
			*trace = append(*trace, providerAttempt{p.Name(), outcome})
		}
		if ok {
			return true, ""
		}
		switch outcome {
		case "none":
			searched = true
		case "skipped":
			// A provider without a required identifier didn't search.
		default:
			sawError = true
		}
	}
	if sawError || !searched {
		return false, "error"
	}
	return false, "none"
}

// extractSRTFromZip returns the content of the first .srt file found in a ZIP archive.
func extractSRTFromZip(data []byte) ([]byte, error) {
	r, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	for _, f := range r.File {
		if strings.ToLower(filepath.Ext(f.Name)) == ".srt" {
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			defer rc.Close()
			return io.ReadAll(rc)
		}
	}
	return nil, fmt.Errorf("no .srt file in ZIP")
}

// containsEpisode reports whether a release name encodes the given season+episode.
// Handles the common S01E01 and 1x01 patterns.
func containsEpisode(release string, season, episode int) bool {
	r := strings.ToLower(release)
	if strings.Contains(r, fmt.Sprintf("s%02de%02d", season, episode)) {
		return true
	}
	return strings.Contains(r, fmt.Sprintf("%dx%02d", season, episode))
}

// matchesKeywords reports whether text contains any of the given keywords (case-insensitive).
func matchesKeywords(text string, keywords []string) bool {
	t := strings.ToLower(text)
	for _, kw := range keywords {
		if strings.Contains(t, kw) {
			return true
		}
	}
	return false
}

// filterByShow applies keyword matching and optional parent-IMDB narrowing to raw search results.
func filterByShow(results []map[string]any, keywords []string, parentIMDBID string) []map[string]any {
	var out []map[string]any
	for _, s := range results {
		if matchesShow(s, keywords) {
			out = append(out, s)
		}
	}
	if parentIMDBID != "" {
		var byIMDB []map[string]any
		for _, s := range out {
			fd := featureDetails(s)
			if fd != nil && fmt.Sprintf("%v", fd["parent_imdb_id"]) == parentIMDBID {
				byIMDB = append(byIMDB, s)
			}
		}
		if len(byIMDB) > 0 {
			return byIMDB
		}
	}
	return out
}
