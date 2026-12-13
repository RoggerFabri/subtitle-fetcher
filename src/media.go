package main

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

var (
	videoExts    = map[string]bool{".mkv": true, ".mp4": true, ".avi": true, ".mov": true, ".m4v": true, ".wmv": true}
	subtitleExts = []string{".srt", ".ass", ".ssa", ".sub"}

	seasonFolderRe = regexp.MustCompile(`(?i)^season\s*\d+$`)
	spacedDashRe   = regexp.MustCompile(`(^|\s)-(\s|$)`)
	nonWordRe      = regexp.MustCompile(`[^\w\s]`)
	parensRe       = regexp.MustCompile(`\(.*?\)|\[.*?\]`)
	multiSpaceRe   = regexp.MustCompile(`\s+`)
)

func hasSubtitle(videoPath string) bool {
	ext := filepath.Ext(videoPath)
	base := videoPath[:len(videoPath)-len(ext)]
	for _, sext := range subtitleExts {
		if _, err := os.Stat(base + sext); err == nil {
			return true
		}
	}
	return false
}

func subtitlePath(videoPath string) string {
	ext := filepath.Ext(videoPath)
	base := videoPath[:len(videoPath)-len(ext)]
	for _, sext := range subtitleExts {
		p := base + sext
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

// dirEntryNameSet maps each non-directory entry's lowercased name to its
// original name. Building this once from a ReadDir result lets the scanner
// detect subtitle sidecars with a map lookup instead of one os.Stat per
// candidate extension — a large win on network-mounted libraries where every
// stat is a round-trip.
func dirEntryNameSet(entries []os.DirEntry) map[string]string {
	names := make(map[string]string, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		names[strings.ToLower(e.Name())] = e.Name()
	}
	return names
}

// subtitleNameFor returns the sidecar subtitle base name for videoName, looked
// up case-insensitively against names (from dirEntryNameSet), or "" if none.
func subtitleNameFor(videoName string, names map[string]string) string {
	ext := filepath.Ext(videoName)
	stem := strings.ToLower(videoName[:len(videoName)-len(ext)])
	for _, sext := range subtitleExts {
		if actual, ok := names[stem+sext]; ok {
			return actual
		}
	}
	return ""
}

// parseSeasonEpisode returns the first season/episode pair a name encodes
// (S01E13 or 1x13), boundary-safe: E13 never reads as E139 and "1x05" never
// matches inside "11x05". For bundles (S01E39E40) it returns the first
// episode; use multiEpisode to detect them.
func parseSeasonEpisode(name string) (season, episode int, ok bool) {
	ref := parseEpisodeRef(name)
	if !ref.ok {
		return 0, 0, false
	}
	return ref.season, ref.episodes[0], true
}

func showNameFromFolder(dir string) string {
	folder := filepath.Base(dir)
	if seasonFolderRe.MatchString(folder) {
		folder = filepath.Base(filepath.Dir(dir))
	}
	name := nonWordRe.ReplaceAllString(folder, " ")
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(name, " "))
}

// episodeTitleFromStem returns the episode title words between the
// season/episode token and the first quality/codec/release tag:
// "Peppa.Pig.S08E52.House.Rules.1080p.WEBRip.10bit.EAC3.2.0.x265-iVy"
// yields "House Rules". Bundles and stems with no title words (metadata
// only) yield "" — callers must not guess a title for them.
func episodeTitleFromStem(stem string) string {
	ref := parseEpisodeRef(stem)
	if !ref.ok || ref.multi {
		return ""
	}
	rest := parensRe.ReplaceAllString(stem[ref.end:], " ")
	rest = spacedDashRe.ReplaceAllString(rest, " ") // " - " separators, not glued tags like x265-iVy
	var words []string
	for _, token := range strings.FieldsFunc(rest, func(r rune) bool {
		return r == '.' || r == '_' || r == '/' || r == ',' || r == ' ' || r == '\t'
	}) {
		if isTitleTag(token) {
			break // quality/release-group tags start here; titles come first
		}
		words = append(words, token)
	}
	return strings.Join(words, " ")
}

func collectVideoFiles(dir string) []string {
	var files []string
	_ = filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		if videoExts[strings.ToLower(filepath.Ext(path))] {
			files = append(files, path)
		}
		return nil
	})
	sort.Strings(files)
	return files
}
