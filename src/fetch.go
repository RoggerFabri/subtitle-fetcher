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
	var fallback *openSubtitlesProvider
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
			if os, ok := p.(*openSubtitlesProvider); ok && mediaType == "series" {
				fallback = os
			}
		case "skipped":
			// A provider without a required identifier didn't search.
		default:
			sawError = true
		}
	}
	// A later provider's numbered match always beats alternate numbering.
	// Don't call OpenSubtitles again after a quota or transport failure.
	if fallback != nil {
		if outcome := fallback.fetchAlternate(videoPath, imdbID); outcome != "" {
			if trace != nil {
				*trace = append(*trace, providerAttempt{fallback.Name(), outcome})
			}
			if outcome == "downloaded" {
				return true, ""
			}
			sawError = sawError || outcome != "none"
		}
	}
	if sawError || !searched {
		return false, "error"
	}
	return false, "none"
}

// extractPickedSRT extracts from a ZIP the user chose by hand. The media type
// isn't known here, so the archive decides: a lone .srt is what the user picked,
// whatever its name, and when neither the video nor any .srt carries an episode
// number it is a movie, which takes the first .srt. Everything else must match
// the video's episode.
func extractPickedSRT(data []byte, stem string) ([]byte, error) {
	r, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	count, numbered := 0, parseEpisodeRef(stem).ok
	for _, f := range r.File {
		if strings.EqualFold(filepath.Ext(f.Name), ".srt") {
			count++
			numbered = numbered || parseEpisodeRef(filepath.Base(f.Name)).ok
		}
	}
	if count == 1 || !numbered {
		stem = ""
	}
	return extractSRTForStem(data, stem)
}

// extractSRTForStem returns the .srt matching the stem's episode, or the first
// .srt when stem is empty (movies).
func extractSRTForStem(data []byte, stem string) ([]byte, error) {
	r, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	target := parseEpisodeRef(stem)
	var chosen, single *zip.File
	count := 0
	for _, f := range r.File {
		if !strings.EqualFold(filepath.Ext(f.Name), ".srt") {
			continue
		}
		if stem == "" {
			chosen = f
			break
		}
		count++
		ref := parseEpisodeRef(filepath.Base(f.Name))
		if !ref.ok {
			single = f
		} else if episodeCompatibleRef(target, ref) {
			if chosen != nil {
				return nil, fmt.Errorf("multiple subtitles match this episode")
			}
			chosen = f
		}
	}
	if chosen == nil && count == 1 {
		chosen = single
	}
	if chosen == nil {
		return nil, fmt.Errorf("no matching .srt file in ZIP")
	}
	rc, err := chosen.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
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
