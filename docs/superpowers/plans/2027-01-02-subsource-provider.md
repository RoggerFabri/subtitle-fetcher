# SubSource Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add SubSource (subsource.net) as a fourth subtitle provider: free official REST API, season-level search, zip downloads with per-episode extraction inside.

**Architecture:** A `subsourceProvider` in `src/subsource.go` implementing the existing `subtitleProvider` interface, modeled on `subdl.go` (query variants, ranked download, `extractSRTForStem`) and `wyzie.go` (single paced gate, ranked multi-link tries, `dailyBlocker` + `quotaBlocker`). Wiring follows the subdl/wyzie pattern in `server.go` / `server_settings.go` / `server_health.go`; the frontend adds one `PROVIDERS` entry. Token format `subsource:<subtitleId>`.

**Tech Stack:** Go (stdlib only — `net/http`, `archive/zip` via existing helpers), plain ES modules frontend, `go test ./...` + `node --test test/web/`.

**Spec:** This plan is the spec. Verified API facts (live, 2027-01-02, with a real free key):

- Base `https://api.subsource.net/api/v1`, auth header `X-API-Key`. Free key: 60 req/min, 1,800/h, 7,200/day.
- `GET /movies/search?searchType=imdb&imdb=tt0791205` → `{"success":true,"data":[{movieId,title,type,imdbId,tmdbId,season,subtitleCount,...}]}` — **one entry per season** for series (Ergo Proxy S0 = 120827, S1 = 108353).
- `GET /movies/search?searchType=text&q=<name>` → same shape, fuzzy (a "pj masks" query returns "The Mask" titles — title matching is the client's job).
- `GET /subtitles?movieId=<id>&language=english&page=<n>` → `{"success":true,"data":[rows],"pagination":{"page","limit":20,"total","pages"},"filters":{...}}`. Language is the **spelled-out name** (`english`, `farsi_persian`); a wrong value answers zero rows, an unfiltered call returns every language. Rows carry `subtitleId`, `language`, `releaseInfo` (array; episode only in this string, e.g. `06 In der Hoehle...` or `Arigatou.Ergo.Proxy.480p...`), `downloads`, `size`, `link`. **There is no episode parameter.**
- `GET /subtitles/{id}/download` → `application/zip` (verified: 24-member season pack, member `Arigatou.Ergo.Proxy.Ep23.[x264.AAC][37985189].srt`).
- 429 responses carry rate-limit info; body/header shape for the daily cap not observed — treat like subdl: daily when body says "daily"/"day", else burst pause on `Retry-After`.

## Global Constraints

- Go, stdlib only, `package main` in `src/`; `gofmt`, `go vet`, `go test ./...` clean (`make fmt vet test`).
- Provider log lines prefixed `[subsource]`, one per file like `[subdl]`/`[wyzie]`; API URLs logged with the key masked as `***` (wyzie pattern).
- API keys never appear in error strings that reach the client (subdl's `subdlHTTPError` rationale: transport errors may embed the URL).
- Outcomes: `"none"` (searched, nothing usable), `"error"`/`"timeout"`/`"quota"` via `providerFailure(err)`, `"skipped"` when a required identifier is missing. Never invent new outcome strings.
- No new dependencies; reuse `dailyBlocker`, `requestGate`, `resetDeadline`, `isDailyLimit`, `nextUTCMidnight`, `formatReset`, `retryAfterDeadline`, `errDailyLimit`, `errProviderCooling`, `parseSeasonEpisode`, `episodeStem`, `episodeTitleFromStem`, `rankEpisodeResults`, `extractSRTForStem`, `extractPickedSRT`, `providerFailure`.
- Frontend: plain ES modules, no build step; `make test-web` (node --test) passes.
- Docs: update `AGENTS.md` (file table + rate-limiting section) and `README.md` (provider table) — repo convention.

## Review Focus

Failure modes the API's oddities imply; each gets a test in the owning task:

1. A season-pack row whose `releaseInfo` has no episode marker must still resolve via the zip's member names (this is the Ergo Proxy case that motivated the provider) — Task 1.
2. A row served under `language=english` that is not actually english must be dropped client-side (SR-21: the server filter is spelling-fragile) — Task 1.
3. Text-search fuzzy matches: a "Peppa Pig" query returning an unrelated title must not download — title comparison before selecting the season entry — Task 1.
4. Series season selection: S02 file must pick the `season:2` entry, not S01 or the specials (S0) entry — Task 1.
5. A daily 429 must block further HTTP calls until the deadline and surface as `"quota"`, not `"error"` — Task 1.

---

### Task 1: Provider core — search + auto-fetch (`src/subsource.go`)

**Files:**
- Create: `src/subsource.go`
- Test: `src/subsource_test.go`

**Interfaces:**
- Consumes: everything in Global Constraints.
- Produces (used by Tasks 2–3):
  - `type subsourceProvider struct { apiKey string; hc *http.Client; base string; blocker dailyBlocker; gate requestGate; spacing time.Duration; ctx context.Context }`
  - `func newSubSourceProvider(apiKey string) *subsourceProvider` — `base: subsourceBase`, `spacing: subsourceRequestSpacing` (1s), 30s client timeout.
  - `const subsourceBase = "https://api.subsource.net/api/v1"`, `subsourceRequestSpacing = time.Second`, `subsourceBurstPause = 60 * time.Second`, `subsourceMaxLinks = 3`.
  - Methods: `Name() "subsource"`, `Open() error`, `Close()`, `FetchSubtitle(...) (bool, string)`, `quotaDeadlineAt(now) (time.Time, bool)`.
  - Internal (Task 2 reuses): `func (p *subsourceProvider) searchMovies(imdbID, show, mediaType string, season int) ([]map[string]any, error)` (movie entries for one show, season already selected), `func (p *subsourceProvider) fetchRows(movieID int) ([]map[string]any, error)` (all english rows, paginated), `func (p *subsourceProvider) downloadZIP(subtitleID int) ([]byte, error)`, `var errSubsourceEmptyLink`.

- [ ] **Step 1: Write failing tests** in `src/subsource_test.go`, transport-injection pattern of `subdl_rate_test.go` (`subsourceTestProvider(handler)` builds the provider with `base: "https://subsource.test/api/v1"` and an `http.Client{Transport: ...}`; responses via a helper returning `*http.Response` with JSON bodies). Fixtures: Ergo Proxy imdb search (S0 120827 / S1 108353, from the live API), english rows with `releaseInfo: ["Arigatou.Ergo.Proxy.480p.[x264.AAC].Dual-Audio"]`, a zip built in-test with `archive/zip` holding `Arigatou.Ergo.Proxy.Ep10.[x264.AAC].srt` + `Ep23...srt`. Tests:
  - `TestSubsourceFetchSeasonPack` — `FetchSubtitle("/media/Ergo Proxy/Season 01/[Judas] Ergo Proxy - 10.mkv", "Ergo Proxy", nil, "0791205", "series", &sync.Mutex{})` → `(true, "")`; the written `.srt` contains the Ep10 member's bytes; the imdb search ran with `searchType=imdb&imdb=tt0791205`, the season entry chosen was 108353, the subtitles call carried `language=english`.
  - `TestSubsourceSeasonSelection` — same show, file `... - 21.mkv` in `Season 02`, entries S0+S1 only → outcome `"none"` (no S2 entry, more than one entry, no guess).
  - `TestSubsourceDropsNonEnglishRow` — server returns a row labeled `english` with `language: "german"` → not offered; outcome `"none"`.
  - `TestSubsourceTextFallback` — `imdbID == ""` → text search `q=Peppa%20Pig`; returned entries whose `title` does not contain the show name (case-insensitive) are ignored → `"none"`; an exact-title entry is used.
  - `TestSubsourcePagination` — `pagination.pages: 2` → both pages fetched, rows from both offered.
  - `TestSubsourceDailyLimit` — 429 with body `{"error":"daily limit"}` → `FetchSubtitle` outcome `"quota"`; a second call makes **zero** HTTP requests; `quotaDeadlineAt` reports next UTC midnight.
  - `TestSubsourceBurstPause` — 429 with `Retry-After: 30` and a non-daily body → outcome via `providerFailure` is not "quota"; gate paused (second call within the window returns `errProviderCooling` without HTTP).
- [ ] **Step 2: Run `go test ./src/ -run TestSubsource -v`** — expect build failure / FAIL.
- [ ] **Step 3: Implement `src/subsource.go`:**
  - `do(req)` like wyzie's: gate enter with `spacing`, read body, close.
  - `searchMovies`: imdb variant when `imdbID != ""` (`searchType=imdb`, `imdb=tt`+id), else `searchType=text&q=`+url.QueryEscape(show) (series) / show (movie). Parse `{success,data}`; `success:false` or `data` empty → no entries. Title filter for text search: `strings.Contains(strings.ToLower(title), strings.ToLower(show))`. Season selection: movie → first entry; series → entry with `season == season` (specials `season == 0` files match the S0 entry); exactly one entry → it; else none.
  - `fetchRows`: `GET /subtitles?movieId=<id>&language=english`, follow `page` while `page < pagination.pages`; keep rows whose `language == "english"` (case-insensitive); cap at 5 pages (100 rows) as a misbehaving-pagination guard.
  - `FetchSubtitle`: mirror `subdlProvider.FetchSubtitle`'s logging shape (`[subsource] <file>: ...`). stem → season/episode via `parseSeasonEpisode`; `searchMovies` → `"none"` when no entry; `fetchRows` → `"none"` when empty; names from `releaseInfo[0]` (fallback `""`); movies clear the stem; `rankEpisodeResults(stem, names, keywords)`; try up to `subsourceMaxLinks` ranked rows: `downloadZIP(subtitleId)` → `extractSRTForStem(data, stem)` → write `<video>.srt` 0o644 → `(true, "")`. `errSubsourceEmptyLink` (404) → try next link; other errors → `providerFailure(err)`. No entry/rows/match → `"none"`.
  - 429 handling in `do`-level response check for search and download alike: `isDailyLimit(status, body)` → `blocker.set(resetDeadline(body, now))`, log once `[subsource] daily limit reached — skipping until <formatReset>`, return `errDailyLimit`; else `gate.pauseUntil(retryAfterDeadline(Retry-After, now, subsourceBurstPause))`, log, return `errProviderCooling`.
  - Transport errors wrapped like `subdlHTTPError` (canceled/timeout preserved, no URL forwarded).
  - `quotaDeadlineAt` → `blocker.deadlineAt(now)`.
  - Log each API call masked: `[subsource] api call: GET <url with key=*** >` — note the key travels in a **header**, so log the URL without headers (nothing to mask); keep the wyzie-style line for parity only if a key could leak — it can't, so plain URL logging is fine.
- [ ] **Step 4: Run tests** — PASS.
- [ ] **Step 5: `make fmt vet test`**, then commit `feat: subsource provider — search and auto-fetch`.

### Task 2: Picker path — `SearchSubtitles` + `DownloadCandidate`

**Files:**
- Modify: `src/subsource.go`
- Test: `src/subsource_test.go`

**Interfaces:**
- Consumes: Task 1's `searchMovies`, `fetchRows`, `downloadZIP`.
- Produces: `SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error)`; `DownloadCandidate(handle, videoPath string) (string, error)`; `func subsourceLanguage(name string) string` (spelled-out → ISO 639-1: `english→en`, `german→de`, `french→fr`, `spanish→es`, `italian→it`, `dutch→nl`, `portuguese→pt`, `russian→ru`, else lowercased first word before `_`, `""→"und"`).

- [ ] **Step 1: Write failing tests:**
  - `TestSubsourceSearchCandidates` — rows → candidates with `Provider: "subsource"`, `Token: "subsource:339735"`, `Language: "en"` for `english`, `Name` from `releaseInfo[0]`, `Downloads` from `downloads`.
  - `TestSubsourceSearchNoIMDB` — empty imdbID → `nil, nil` (picker needs the identifier chain to behave like wyzie's: no id, no search).
  - `TestSubsourceDownloadCandidate` — handle `"339735"` → zip → `extractPickedSRT` (archive decides, matching the subdl picker path) → writes `<video>.srt`, returns its base name. Bad handle (non-numeric) → error, no HTTP.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** `SearchSubtitles`: season selection as in Task 1 (specials → S0 entry when present); map rows via `subsourceLanguage`; skip rows without `subtitleId`. `DownloadCandidate`: parse `strconv.Atoi(handle)`, `downloadZIP`, `extractPickedSRT(data, episodeStem(videoPath))`, write, return base name.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat: subsource picker search and candidate download`.

### Task 3: Server wiring — settings, health, cache, order migration

**Files:**
- Modify: `src/server.go` (constants + cache field), `src/server_settings.go`, `src/server_health.go`
- Test: `src/subsource_wiring_test.go` (follow `server_test.go`'s httptest + temp-DB setup)

**Interfaces:**
- Consumes: `newSubSourceProvider` (Task 1).
- Produces: `settingSubSourceApiKey = "subsource_api_key"`, `settingSubSourceEnabled = "subsource_enabled"` (server.go); `func (s *server) subSource() *subsourceProvider` (cached on `s.subsourceProv` under `provMu`, rebuilt when the stored key differs — the `s.subDL()` pattern); `func normalizeProviderOrder(orderStr string) []string` (appends any known provider missing from the stored order, known = `opensubtitles, subdl, wyzie, subsource` — the one-time migration for existing installs whose stored `provider_order` predates subsource).

- [ ] **Step 1: Write failing tests:**
  - `TestNormalizeProviderOrderAppendsSubsource` — `"opensubtitles,subdl,wyzie"` → 4 names, subsource last; already-4 → unchanged; empty → default order.
  - `TestSubsourceSettingsRoundTrip` — POST `/api/settings` with `{"subsource":{"enabled":true,"api_key":"k"}}` → GET returns `subsource.api_key == "k"`, `enabled == true`; a masked/empty `api_key` does not clear the stored key (existing rule).
  - `TestSubsourceHealthConfigured` — with key stored, `/api/health` reports `providers.subsource.configured == true`; without, false.
  - `TestSubsourceLoadedInOrder` — `loadProviders` with all four configured returns 4 providers, subsource present, cached instance reused across calls (same pointer), key change evicts.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement:**
  - `server.go`: the two constants; `subsourceProv *subsourceProvider` next to `subdlProv`/`wyzieProv` (comment: cached keyed providers keep cooldown state).
  - `server_settings.go`: `providerDefaults` gains `settingSubSourceEnabled: "1"` and the order default becomes `"opensubtitles,subdl,wyzie,subsource"`; `handleGetSettings` + `handleHealth` + `loadProviders` parse order through `normalizeProviderOrder`; GET case `"subsource"` returns `api_key`; save loop name list gains `"subsource"`, its case sets the key (non-empty only) and evicts `s.subsourceProv` under `provMu` (wyzie pattern).
  - `server_health.go`: `handleHealth` case → `configured = key != ""`; `handleTestProvider` case `"subsource"` → key check, then `p.searchMovies("0816692", "Interstellar", "movie", 0)` (Interstellar, the wyzie test's title) → `{ok:true, results:<entries>}`; `loadProviders` case `"subsource"` → `s.subSource()`.
  - Export/import needs no change (generic over the settings table).
- [ ] **Step 4: Run, expect PASS; `make fmt vet test`.**
- [ ] **Step 5: Commit** `feat: wire subsource into settings, health and provider chain`.

### Task 4: Frontend + docs

**Files:**
- Modify: `src/web/js/screens/settingsModel.js`, `test/web/settingsModel.test.mjs`, `AGENTS.md`, `README.md`

**Interfaces:**
- Consumes: Task 3's save/get contract (`subsource: {enabled, api_key}` — the generic apiKey branch of `toPayload` already produces exactly this).
- Produces: `PROVIDERS.subsource = { label: 'SubSource', fields: [{ key: 'apiKey', label: 'API key' }], keyUrl: 'https://subsource.net/api-docs', note: 'Free key: 7,200 requests a day. Searches by season; the episode is matched inside the download.' }`.

- [ ] **Step 1: Update `test/web/settingsModel.test.mjs`** — the "PROVIDERS describes each provider" test gains subsource assertions (fields `['apiKey']`, keyUrl); the fixture order stays 3 names (server migration appends), but add one case: `toDraft` on a settings body whose `provider_order` lacks subsource still yields the three; `toPayload` round-trip includes `subsource: {enabled, api_key}`. Run `make test-web` → FAIL first.
- [ ] **Step 2: Add the `PROVIDERS.subsource` entry.** Run `make test-web` → PASS.
- [ ] **Step 3: Docs** — `AGENTS.md`: file-table row `subsource.go | SubSource API client + subtitleProvider implementation`; rate-limiting section: one sentence (1 s pacing like wyzie; daily 429 blocks until next UTC midnight; 60 s burst pause); note the order migration in the settings paragraph. `README.md` provider table row: `| [SubSource](https://subsource.net) | API key | Season-level search; episode matched from the zip. Free key: 7,200 requests/day. |`
- [ ] **Step 4: `make test-web`, `make test`, commit** `feat: subsource in settings UI and docs`.

---

## Self-review notes

- Spec coverage: API facts → Task 1 tests; interface compliance → Tasks 1–2; wiring incl. migration for existing installs → Task 3; UI + docs → Task 4. Export/import covered by "no change" rationale.
- Review Focus 1–5 each pinned by a named Task 1 test.
- Not doing (YAGNI): `productionType` filtering (values `retail/translated/improved/transcript` — semantics unverified, Ergo rows carry `null`); upload (documented API is GET-only); `source=`-style multi-source logic (n/a).