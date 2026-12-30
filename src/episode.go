package main

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// One boundary-safe parser for season/episode tokens, shared by
// parseSeasonEpisode, episodeTitleFromStem, multiEpisode, episodeCompatible
// and the providers' result selection. Deliberately strict: resolution-like
// tokens (1920x1080), codec tags (10bit, x265) and partial numbers (E13
// inside E139, "1x05" inside "11x05") never parse as season/episode.
//
// episodeRef is the season and episode numbers a name encodes. episodes holds
// every episode the name covers — a bundle (S01E39E40) or range (S01E39-E40)
// yields both — and multi reports more than one. end is the index just past
// the token, so a title can be read from what follows.
type episodeRef struct {
	season   int
	episodes []int
	multi    bool
	ok       bool
	end      int
}

// Boundaries are "not alphanumeric", not \b: \b counts "_" as a word
// character, which would miss local stems like peppa_pig_s01e05_hiccups.
const (
	epBefore = `(?i)(?:^|[^0-9A-Za-z])`
	epAfter  = `(?:[^0-9A-Za-z]|$)`
	epGap    = `[ ._-]*` // S01 E01, S01.E01, S01 - E01
)

var (
	// S01E39-E40 / S01E39-40, optional E before the second number. A plain
	// second number needs a full boundary, or "S01E01-10bit" would be a range.
	epRangeRe = regexp.MustCompile(epBefore + `S(\d{1,4})` + epGap + `E(\d{1,4})-(?:E(\d{1,4})(?:[^0-9]|$)|(\d{1,4})` + epAfter + `)`)
	// S01E13 single, S01E39E40 concatenated bundle, with an optional release
	// version (S01E13v2). A title may follow without a separator (S01E04Loves).
	epBundleRe = regexp.MustCompile(epBefore + `S(\d{1,4})` + epGap + `(E\d{1,4}(?:[ ._]*E\d{1,4})*)(?:[^0-9]|$)`)
	epNumRe    = regexp.MustCompile(`(?i)E(\d+)`)
	// 1x05 / 11x05. The season is capped at two digits, so 1920x1080-style
	// resolutions never match; the left boundary makes a full 11x05 parse as
	// season 11, never as "1x05" inside it.
	epNxNRe = regexp.MustCompile(epBefore + `(\d{1,2})x(\d{1,4})` + epAfter)
	// Season 1 Episode 3 / Season 01 - Ep.03. "Episode 1-8" is a pack, not
	// episode 1, so a hyphen glued to another number does not end the token.
	epWordsRe = regexp.MustCompile(epBefore + `Season[ ._-]*(\d{1,4})[ ._,-]*Ep(?:isode)?[ ._-]*(\d{1,4})(?:[^0-9A-Za-z-]|-[^0-9]|$)`)

	versionRe = regexp.MustCompile(`(?i)^v\d(?:[^0-9A-Z]|$)`)

	// Quality/codec/release tags that end an episode title ("1080p", "x265",
	// "WEBRip"). A codec glued to its release group ("x265-iVy") counts when
	// its first hyphen-separated part is such a tag.
	titleTagRe = regexp.MustCompile(`^(?:\d{3,4}[pi]|\d{3,4}x\d{3,4}|[xh]\.?26[45]|hevc|avc|vc1|xvid|divx|\d{1,2}bit|e-?ac3|ac3|aac\d?|ddp\d?(?:\.\d)?|truehd|dts(?:-hd)?|atmos|flac|mp[23]|web-?rip|web-?dl|hdtv|dvd(?:rip)?|bluray|bdrip|brrip|bdremux|remux|repack|mkv|mp4|avi|mov)$`)
)

// maxEpisodeRange caps range expansion so a malformed token cannot blow up
// memory; realistic episode ranges are a handful of episodes.
const maxEpisodeRange = 256

func parseEpisodeRef(name string) episodeRef {
	if m := epRangeRe.FindStringSubmatchIndex(name); m != nil {
		season, _ := strconv.Atoi(name[m[2]:m[3]])
		from, _ := strconv.Atoi(name[m[4]:m[5]])
		last := m[6:8]
		if last[0] < 0 {
			last = m[8:10]
		}
		to, _ := strconv.Atoi(name[last[0]:last[1]])
		if from > to {
			from, to = to, from
		}
		episodes := []int{from}
		if to-from <= maxEpisodeRange {
			episodes = make([]int, 0, to-from+1)
			for e := from; e <= to; e++ {
				episodes = append(episodes, e)
			}
		} else {
			episodes = append(episodes, to) // endpoints only; multi stays true
		}
		return episodeRef{season: season, episodes: episodes, multi: to > from, ok: true, end: last[1]}
	}
	if m := epBundleRe.FindStringSubmatchIndex(name); m != nil {
		season, _ := strconv.Atoi(name[m[2]:m[3]])
		var episodes []int
		for _, em := range epNumRe.FindAllStringSubmatch(name[m[4]:m[5]], -1) {
			e, _ := strconv.Atoi(em[1])
			episodes = append(episodes, e)
		}
		end := m[5] + versionSuffixLen(name[m[5]:])
		return episodeRef{season: season, episodes: episodes, multi: len(episodes) > 1, ok: true, end: end}
	}
	for _, re := range []*regexp.Regexp{epNxNRe, epWordsRe} {
		if m := re.FindStringSubmatchIndex(name); m != nil {
			season, _ := strconv.Atoi(name[m[2]:m[3]])
			episode, _ := strconv.Atoi(name[m[4]:m[5]])
			return episodeRef{season: season, episodes: []int{episode}, ok: true, end: m[5]}
		}
	}
	return episodeRef{}
}

// versionSuffixLen is the length of a release version glued to an episode
// number ("v2" in "S01E03v2"), which is not part of the title.
func versionSuffixLen(rest string) int {
	if versionRe.MatchString(rest) {
		return 2
	}
	return 0
}

// multiEpisode reports whether the stem encodes more than one episode
// (S01E39E40, S01E39-E40). Bundles have no single title and are never
// auto-matched against a single-episode release.
func multiEpisode(stem string) bool {
	ref := parseEpisodeRef(stem)
	return ref.ok && ref.multi
}

// episodeCompatible reports whether a release name may serve the stem's
// episode. An explicitly numbered release must carry the same season and
// exactly the same episode set (S01E39-E40 counts as {39,40}); a release
// without any season/episode token is allowed only for a normal single
// numbered target, because the provider search already constrains it —
// never for specials (season 0), unnumbered targets or bundles. No fuzzy
// matching: E13 never accepts E139 and 1x05 never accepts 11x05.
func episodeCompatible(stem, release string) bool {
	return episodeCompatibleRef(parseEpisodeRef(stem), parseEpisodeRef(release))
}

func episodeCompatibleRef(target, release episodeRef) bool {
	if !target.ok {
		return false // specials and unnumbered targets: nothing to confirm against
	}
	if release.ok {
		return release.season == target.season && slices.Equal(target.episodes, release.episodes)
	}
	return !target.multi && len(target.episodes) == 1 && target.season != 0
}

// Only movies (empty stem) can pick by keyword alone. With a series the
// number outranks keywords; within a tier keep the first matching upload.
func chooseEpisodeResult(stem string, names []string, keywords []string) int {
	if ranked := rankEpisodeResults(stem, names, keywords); len(ranked) > 0 {
		return ranked[0]
	}
	return -1
}

// rankEpisodeResults returns the indexes of every acceptable result, best
// first by chooseEpisodeResult's rules; ties keep the provider's order.
func rankEpisodeResults(stem string, names []string, keywords []string) []int {
	target := parseEpisodeRef(stem)
	type scored struct{ index, score int }
	var accepted []scored
	for i, name := range names {
		score := 0
		if stem != "" {
			ref := parseEpisodeRef(name)
			if !episodeCompatibleRef(target, ref) {
				continue
			}
			if ref.ok {
				score = 2
			}
		}
		if matchesKeywords(name, keywords) {
			score++
		}
		accepted = append(accepted, scored{i, score})
	}
	slices.SortStableFunc(accepted, func(a, b scored) int { return b.score - a.score })
	ranked := make([]int, len(accepted))
	for i, s := range accepted {
		ranked[i] = s.index
	}
	return ranked
}

// isTitleTag reports whether a token after the season/episode marks the start
// of quality/codec/release-group junk rather than episode-title words.
func isTitleTag(token string) bool {
	token = strings.ToLower(token)
	if titleTagRe.MatchString(token) {
		return true
	}
	if i := strings.IndexByte(token, '-'); i > 0 { // "x265-ivy"
		return titleTagRe.MatchString(token[:i])
	}
	return false
}
