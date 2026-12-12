package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// nfoResponse is the payload returned by GET /api/media/{id}/nfo: the parsed
// metadata alongside the raw XML so the viewer can offer a formatted card and a
// raw-XML toggle, plus the art images found in the media folder.
type nfoResponse struct {
	Type   string    `json:"type"`              // movie | tvshow | episodedetails
	ImdbID string    `json:"imdb_id,omitempty"` // numeric, no "tt" prefix
	Path   string    `json:"path"`
	Data   *nfoData  `json:"data,omitempty"`
	Art    []artItem `json:"art,omitempty"`
	Raw    string    `json:"raw"`
}

func (s *server) handleMediaNFO(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		jsonError(w, "bad id", http.StatusBadRequest)
		return
	}
	var nfoPath, mediaPath string
	if err := s.db.QueryRow(`SELECT nfo_path, path FROM media WHERE id=?`, id).Scan(&nfoPath, &mediaPath); err != nil {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	if nfoPath == "" {
		jsonError(w, "no NFO for this media", http.StatusNotFound)
		return
	}
	data, err := os.ReadFile(nfoPath)
	if err != nil {
		jsonError(w, "read failed: "+err.Error(), http.StatusInternalServerError)
		return
	}

	resp := nfoResponse{Path: nfoPath, Raw: string(data), Art: discoverArt(mediaPath)}
	if n, err := parseNFOBytes(data); err == nil {
		resp.Data = n
		resp.Type = n.Root
		resp.ImdbID = n.imdbID()
	}
	jsonOK(w, resp)
}

// handleMediaArt either lists the art images found in a media folder
// (?list=1, JSON, no NFO required) or serves one image file from it. The name
// is a relative path — a bare filename, or one season level down such as
// "Season 01/season01-poster.jpg" — with an image extension. Absolute paths
// are rejected, and the cleaned path must stay inside the media folder
// (escapes get a 404, same as a missing file), so this can't be used to read
// arbitrary files off disk.
func (s *server) handleMediaArt(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		jsonError(w, "bad id", http.StatusBadRequest)
		return
	}
	var mediaPath string
	lookupErr := s.db.QueryRow(`SELECT path FROM media WHERE id=?`, id).Scan(&mediaPath)
	if r.URL.Query().Get("list") == "1" {
		// Listing mode: return the folder's art inventory without needing an
		// NFO. Unknown media id is 404; a folder with no images is an empty
		// array, never null and never 404.
		if lookupErr != nil {
			jsonError(w, "not found", http.StatusNotFound)
			return
		}
		items := discoverArt(mediaPath)
		if items == nil {
			items = []artItem{}
		}
		jsonOK(w, map[string]any{"items": items})
		return
	}
	name := r.URL.Query().Get("name")
	if name == "" || filepath.IsAbs(name) || !imageExts[strings.ToLower(filepath.Ext(name))] {
		jsonError(w, "bad art name", http.StatusBadRequest)
		return
	}
	if lookupErr != nil {
		jsonError(w, "not found", http.StatusNotFound)
		return
	}
	root := filepath.Clean(mediaPath)
	full := filepath.Join(root, name)
	// Defence in depth: confirm the cleaned path stays inside the media folder
	// before touching the filesystem. A clean relative path that escapes always
	// starts with a ".." element, so one prefix check covers every depth.
	if rel, err := filepath.Rel(root, full); err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		jsonError(w, "art not found", http.StatusNotFound)
		return
	}
	info, err := os.Stat(full)
	if err != nil || info.IsDir() {
		jsonError(w, "art not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeFile(w, r, full)
}
