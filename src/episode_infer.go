package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// A free-standing number of up to three digits, optionally with a release
// version ("03v2"). Longer numbers are years, resolutions or codecs.
var bareNumRe = regexp.MustCompile(`(?i)(?:^|[^0-9A-Z])(\d{1,3})(?:v\d)?(?:[^0-9A-Z]|$)`)

type bareNumber struct{ start, end, value int }

// bareNumbers returns every free-standing number in the stem. Neighbours may
// share a separator, so each search resumes on the previous match's last byte.
func bareNumbers(stem string) []bareNumber {
	var out []bareNumber
	for from := 0; from < len(stem); {
		m := bareNumRe.FindStringSubmatchIndex(stem[from:])
		if m == nil {
			break
		}
		start, end := from+m[2], from+m[3]
		value, _ := strconv.Atoi(stem[start:end])
		out = append(out, bareNumber{start, end, value})
		from = end
	}
	return out
}

// inferEpisodeStems numbers the video stems of one season folder that carry no
// season/episode token ("[Group] Show - 03") by comparing them: the episode is
// the first number that changes between files sharing the text before it, so a
// number in the show's own name ("The 100 - 03") is never taken for it.
//
// The result maps such a stem to an equivalent one parseEpisodeRef can read
// ("S01E03"), keeping what follows the number so the title stays available.
// A number claimed twice, or already used by an explicitly numbered file, is
// left out: a missing number is recoverable, a wrong one fetches the wrong
// subtitle. Only season 1 is inferred, because later seasons of anime often
// carry on counting from the season before.
func inferEpisodeStems(season int, stems []string) map[string]string {
	if season != 1 {
		return nil
	}
	taken := map[int]int{} // episode number → files claiming it
	numbers := map[string][]bareNumber{}
	values := map[string]map[int]bool{} // text before a number → its values
	for _, stem := range stems {
		if ref := parseEpisodeRef(stem); ref.ok {
			if ref.season == season {
				for _, episode := range ref.episodes {
					taken[episode]++
				}
			}
			continue
		}
		found := bareNumbers(stem)
		numbers[stem] = found
		for _, n := range found {
			before := strings.ToLower(stem[:n.start])
			if values[before] == nil {
				values[before] = map[int]bool{}
			}
			values[before][n.value] = true
		}
	}

	picked := map[string]bareNumber{}
	for stem, found := range numbers {
		for _, n := range found {
			if len(values[strings.ToLower(stem[:n.start])]) > 1 {
				picked[stem] = n
				taken[n.value]++
				break
			}
		}
	}

	inferred := make(map[string]string, len(picked))
	for stem, n := range picked {
		if n.value > 0 && taken[n.value] == 1 {
			rest := stem[n.end+versionSuffixLen(stem[n.end:]):]
			inferred[stem] = fmt.Sprintf("S%02dE%02d%s", season, n.value, rest)
		}
	}
	return inferred
}

// episodeStem returns the video's file name without extension, in a form
// parseEpisodeRef can read: the name itself, or its inferEpisodeStems
// equivalent when only the folder around it reveals the number. The scanner,
// the watcher and every provider number a video through it, so they agree.
func episodeStem(videoPath string) string {
	stem := strings.TrimSuffix(filepath.Base(videoPath), filepath.Ext(videoPath))
	if parseEpisodeRef(stem).ok {
		return stem
	}
	dir := filepath.Dir(videoPath)
	season := parseSeasonFromFolder(filepath.Base(dir))
	if season != 1 {
		return stem // not inferable; skip reading the folder
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return stem
	}
	if numbered, ok := inferEpisodeStems(season, videoStems(entries))[stem]; ok {
		return numbered
	}
	return stem
}

func videoStems(entries []os.DirEntry) []string {
	var stems []string
	for _, e := range entries {
		ext := filepath.Ext(e.Name())
		if !e.IsDir() && videoExts[strings.ToLower(ext)] {
			stems = append(stems, strings.TrimSuffix(e.Name(), ext))
		}
	}
	return stems
}
