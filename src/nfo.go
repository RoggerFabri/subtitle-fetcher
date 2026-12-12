package main

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// nfoActor is one cast/crew entry from an NFO file.
type nfoActor struct {
	Name string `xml:"name,omitempty" json:"name,omitempty"`
	Role string `xml:"role,omitempty" json:"role,omitempty"`
	Type string `xml:"type,omitempty" json:"type,omitempty"`
}

// nfoSet is the <set> (collection) element. It's a pointer field on nfoData so
// XML marshaling can omit it entirely when absent — encoding/xml's omitempty
// suppresses nil pointers but not empty structs.
type nfoSet struct {
	Name string `xml:"name,omitempty" json:"name,omitempty"`
}

// nfoData is a superset of the Kodi/Jellyfin <movie>, <tvshow>, and
// <episodedetails> schemas. No XMLName is declared, so a single struct
// unmarshals any of the three root elements; fields absent from a given file
// simply stay zero-valued. The xml tags carry omitempty so the same struct can
// be marshaled back out (see nfo_write.go) without emitting empty tags; that
// option is ignored when unmarshaling, so the read path is unaffected.
type nfoData struct {
	Title         string     `xml:"title,omitempty" json:"title,omitempty"`
	OriginalTitle string     `xml:"originaltitle,omitempty" json:"original_title,omitempty"`
	ShowTitle     string     `xml:"showtitle,omitempty" json:"show_title,omitempty"`
	Year          int        `xml:"year,omitempty" json:"year,omitempty"`
	Plot          string     `xml:"plot,omitempty" json:"plot,omitempty"`
	Tagline       string     `xml:"tagline,omitempty" json:"tagline,omitempty"`
	Rating        float64    `xml:"rating,omitempty" json:"rating,omitempty"`
	MPAA          string     `xml:"mpaa,omitempty" json:"mpaa,omitempty"`
	Runtime       int        `xml:"runtime,omitempty" json:"runtime,omitempty"`
	Premiered     string     `xml:"premiered,omitempty" json:"premiered,omitempty"`
	Aired         string     `xml:"aired,omitempty" json:"aired,omitempty"`
	EndDate       string     `xml:"enddate,omitempty" json:"end_date,omitempty"`
	Status        string     `xml:"status,omitempty" json:"status,omitempty"`
	Genres        []string   `xml:"genre,omitempty" json:"genres,omitempty"`
	Studios       []string   `xml:"studio,omitempty" json:"studios,omitempty"`
	Directors     []string   `xml:"director,omitempty" json:"directors,omitempty"`
	Actors        []nfoActor `xml:"actor,omitempty" json:"actors,omitempty"`

	// IMDB id appears under different tags across the three schemas:
	// <imdbid> on movies/episodes, <imdb_id> on shows, and <id> holds a
	// "tt…" value on movies but a numeric TVDB id on shows — so <id> is only
	// trusted when it carries the "tt" prefix (see imdbID). When writing we
	// populate only IMDBID.
	IMDBID    string `xml:"imdbid,omitempty" json:"-"`
	IMDBIDAlt string `xml:"imdb_id,omitempty" json:"-"`
	GenericID string `xml:"id,omitempty" json:"-"`

	Collection *nfoSet `xml:"set,omitempty" json:"collection,omitempty"`

	// Root is the XML root element name (movie | tvshow | episodedetails),
	// filled in after decoding so callers can tell the schemas apart.
	Root string `xml:"-" json:"root,omitempty"`
}

// imdbID returns the numeric IMDB id (no "tt" prefix), or "" if the NFO carries
// none. It tolerates the tag-name variance across NFO schemas.
func (n *nfoData) imdbID() string {
	for _, c := range []string{n.IMDBID, n.IMDBIDAlt, n.GenericID} {
		c = strings.TrimSpace(c)
		if strings.HasPrefix(c, "tt") {
			return strings.TrimPrefix(c, "tt")
		}
	}
	return ""
}

// passthroughCharset lets the XML decoder accept declared charsets it doesn't
// natively support (e.g. windows-1252) by reading the bytes as-is rather than
// failing outright — NFO metadata is overwhelmingly ASCII/UTF-8.
func passthroughCharset(_ string, input io.Reader) (io.Reader, error) {
	return input, nil
}

// parseNFOBytes decodes NFO XML and records its root element name.
func parseNFOBytes(data []byte) (*nfoData, error) {
	var n nfoData
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.CharsetReader = passthroughCharset
	if err := dec.Decode(&n); err != nil {
		return nil, err
	}

	d2 := xml.NewDecoder(bytes.NewReader(data))
	d2.CharsetReader = passthroughCharset
	for {
		tok, err := d2.Token()
		if err != nil {
			break
		}
		if se, ok := tok.(xml.StartElement); ok {
			n.Root = se.Name.Local
			break
		}
	}
	return &n, nil
}

// parseNFO reads and decodes an NFO file from disk.
func parseNFO(path string) (*nfoData, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return parseNFOBytes(data)
}

// findNFO returns the path to the metadata NFO for a media folder, or "" if
// none exists. Series use tvshow.nfo; movies prefer movie.nfo and fall back to
// any "<video>.nfo" sidecar. entries is the already-read directory listing.
func findNFO(dir, typ string, entries []os.DirEntry) string {
	names := make(map[string]string, len(entries)) // lowercased -> actual
	for _, e := range entries {
		if !e.IsDir() {
			names[strings.ToLower(e.Name())] = e.Name()
		}
	}
	if typ == "series" {
		if a, ok := names["tvshow.nfo"]; ok {
			return filepath.Join(dir, a)
		}
		return ""
	}
	if a, ok := names["movie.nfo"]; ok {
		return filepath.Join(dir, a)
	}
	for lower, actual := range names {
		if strings.HasSuffix(lower, ".nfo") {
			return filepath.Join(dir, actual)
		}
	}
	return ""
}

// artItem is one image found in a media folder, ready for the viewer carousel.
type artItem struct {
	Name  string `json:"name"`  // bare filename, e.g. "folder.jpg"
	Label string `json:"label"` // friendly label, e.g. "Poster"
}

var imageExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".webp": true, ".bmp": true, ".gif": true,
}

var seasonPosterRe = regexp.MustCompile(`^season(\d+)-poster$`)

// seasonSubdirRe matches art subfolder names that START with a season marker
// — "Season 01", "Season01", "season 2" — case-insensitively, capturing the
// season number. (scanner.go's seasonDirRe is unanchored: it pulls a season
// number out of any folder name; this one only recognises season art dirs.)
var seasonSubdirRe = regexp.MustCompile(`(?i)^season\s*(\d+)`)

// seasonArtRankBase offsets season-subfolder art past every top-level rank
// (0-10 from artLabelAndRank) so listings keep top-level items first, then
// seasons in numeric order (rank 100+season number), filenames alphabetically
// within a season (the existing name tie-break).
const seasonArtRankBase = 100

// artLabelAndRank maps a known Kodi/Jellyfin art filename to a friendly label
// and a sort priority (lower = shown first). Unknown images keep their filename
// and sort last.
func artLabelAndRank(name string) (string, int) {
	stem := strings.ToLower(strings.TrimSuffix(name, filepath.Ext(name)))
	switch stem {
	case "poster", "folder", "cover":
		return "Poster", 0
	case "keyart":
		return "Key Art", 1
	case "backdrop", "fanart", "background":
		return "Backdrop", 2
	case "landscape":
		return "Landscape", 3
	case "banner":
		return "Banner", 4
	case "thumb":
		return "Thumbnail", 5
	case "logo", "clearlogo":
		return "Logo", 6
	case "clearart":
		return "Clear Art", 7
	case "disc", "discart":
		return "Disc", 8
	}
	if m := seasonPosterRe.FindStringSubmatch(stem); m != nil {
		n, _ := strconv.Atoi(m[1])
		return fmt.Sprintf("Season %d Poster", n), 9
	}
	return name, 10
}

// discoverArt lists the image files in a media folder, ordered poster-first
// for the carousel: top-level images ranked by artLabelAndRank, then images
// from one level of "Season NN" subfolders. Season items get relative-path
// names with forward slashes ("Season 01/season01-poster.jpg"); a filename
// that already carries a season number ("season01-poster.jpg") keeps its
// "Season N Poster" label from artLabelAndRank, while a bare "poster.jpg" or
// "folder.jpg" inside a season folder is relabelled from the folder's season
// number so the web kit's season-poster pick still sees it.
func discoverArt(dir string) []artItem {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	type ranked struct {
		item artItem
		rank int
	}
	var items []ranked
	for _, e := range entries {
		if e.IsDir() || !imageExts[strings.ToLower(filepath.Ext(e.Name()))] {
			continue
		}
		label, rank := artLabelAndRank(e.Name())
		items = append(items, ranked{artItem{Name: e.Name(), Label: label}, rank})
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		m := seasonSubdirRe.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		seasonNo, _ := strconv.Atoi(m[1])
		sub, err := os.ReadDir(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		for _, se := range sub {
			if se.IsDir() || !imageExts[strings.ToLower(filepath.Ext(se.Name()))] {
				continue
			}
			label, _ := artLabelAndRank(se.Name())
			if label == "Poster" {
				label = fmt.Sprintf("Season %d Poster", seasonNo)
			}
			name := e.Name() + "/" + se.Name()
			items = append(items, ranked{artItem{Name: name, Label: label}, seasonArtRankBase + seasonNo})
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].rank != items[j].rank {
			return items[i].rank < items[j].rank
		}
		return items[i].item.Name < items[j].item.Name
	})
	out := make([]artItem, len(items))
	for i, r := range items {
		out[i] = r.item
	}
	return out
}

// nfoInfo holds the scan-time fields extracted from a media NFO.
type nfoInfo struct {
	path   string
	year   int
	status string
	imdb   string // numeric, no "tt" prefix
	title  string
}

// parseMediaNFO locates and parses the metadata NFO for a media folder,
// returning nil when the folder has no NFO. It reads the directory itself so it
// can run independently of the file-scan pass.
func parseMediaNFO(dir, typ string) *nfoInfo {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	path := findNFO(dir, typ, entries)
	if path == "" {
		return nil
	}
	n, err := parseNFO(path)
	if err != nil {
		// Record the path anyway so the row still offers an NFO button; the
		// viewer surfaces the parse error on open.
		return &nfoInfo{path: path}
	}
	return &nfoInfo{
		path:   path,
		year:   n.Year,
		status: strings.TrimSpace(n.Status),
		imdb:   n.imdbID(),
		title:  strings.TrimSpace(n.Title),
	}
}
