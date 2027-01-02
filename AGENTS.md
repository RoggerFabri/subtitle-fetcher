# AGENTS.md

This file provides guidance to AI coding agents when working with code in this repository.

## Building and running

```bash
make build

# Web UI (primary mode)
./subtitle-fetcher --serve <root> [--port 8080]

# Legacy CLI batch fetch
./subtitle-fetcher -u <username> -p <password> -k <api-key> -d <directory> [-w <workers>]
```

### Makefile targets

| Target | Description |
| --- | --- |
| `make build` | Compile to `subtitle-fetcher` / `subtitle-fetcher.exe` |
| `make clean` | Remove compiled binaries |
| `make fmt` | Format all Go source files with `gofmt` |
| `make vet` | Run `go vet` |
| `make test` | Run `go test ./...` |
| `make test-web` | Run the web UI unit tests (`node --test test/web/`, Node 20+; not part of `build`) |
| `make demo` | Generate a fake library (`dev/demo-library.sh`) and serve the UI on it at `:9292`; `DEMO_ARGS=--large` for ~1,100 titles |

Run the binary from the repo root while working on the UI: it then serves `src/web` from disk (with hot reload) instead of the embedded copy.

## Repository layout

```text
src/                   Go source files (package main)
src/web/               Static frontend (plain ES modules, no build step; embedded via go:embed)
src/web/index.html     Shell: top bar, bottom tab bar (phones), title panel, toasts, <dialog>s
src/web/fonts/         Atkinson Hyperlegible Next (OFL), self-hosted
src/web/css/           tokens.css (design tokens), themes.css (per-theme overrides),
                       base.css (shared), one file per screen (missing, library, title, picker, settings)
src/web/js/
  main.js              Boot: router, screen mounting, hot reload, "/" search shortcut
  router.js            Hash routes #/missing, #/library, #/retry, #/title/{id}, #/settings/{section}
  state.js, events.js  Shared state and a tiny event bus ('data', 'files', 'busy', 'route', 'scan')
  data.js              Loads report/settings/health/files; summarize()
  actions.js           data-action click delegation (no inline handlers)
  fetching.js          fetchTitle/fetchSeason/fetchFile + busy keys
  scan.js, status.js   Scan polling and the top-bar status area
  queue.js             "Fetch all missing" queue (2 at a time, auto-stops after 5 empty titles)
  theme.js             Theme list and switching (theme-boot.js applies it before first paint)
  api.js               All fetch() calls to the backend
  utils.js, icons.js   esc(), toast(), formatters; inline SVG icons
  components/          captionStrip, titleRow, dialog
  screens/             missing, library (+ libraryFilters), title (+ titleData), settings (+ settingsModel), setup, retry (+ retryModel)
  dialogs/             picker, imdb, preview
test/web/              node --test unit tests for the DOM-free modules
dev/demo-library.sh    Fake library generator used by `make demo`
data/                  Runtime data (gitignored)
  subtitles.db         SQLite database
Dockerfile
docker-compose.yaml
```

## Architecture

### Go source files (`src/`, `package main`)

| File | Responsibility |
| --- | --- |
| `main.go` | Entry point; dispatches to serve, scan, or legacy CLI mode |
| `config.go` | CLI flag parsing; defines `Config` and mode helpers |
| `server.go` | HTTP server, all API route handlers, `apiMedia`/`apiFile` types |
| `db.go` | SQLite schema, migrations, `upsertMedia`, `upsertFile`; respects `DB_PATH` env var |
| `scanner.go` | Recursive FS walk; writes scan results to DB |
| `media.go` | Video file discovery, subtitle sidecar detection, `subtitlePath` |
| `episode.go` | `parseEpisodeRef`: explicit season/episode tokens in file and release names, and matching between them |
| `episode_infer.go` | `episodeStem`: the one way to number a local video; falls back to comparing the files of a `Season 1` folder (`Show - 03`). Never used on release names |
| `fetch.go` | `subtitleProvider` interface, `SubtitleCandidate` struct, `fetchWithProviders`, ZIP extraction |
| `cooldown.go` | `dailyBlocker`: per-provider daily-quota cooldown (SubDL/Wyzie), `reset_at` parsing, daily-vs-burst 429 detection |
| `retry.go` | Retry queue: `retryBackoff`/`retryDue` (24 h→30 d, terminal at 6 attempts), `sweepRetryable` hooked into the auto-scan |
| `opensubtitles.go` | OpenSubtitles REST API client + `subtitleProvider` implementation |
| `subdl.go` | SubDL API client + `subtitleProvider` implementation |
| `wyzie.go` | Wyzie API client + `subtitleProvider` implementation |
| `subsource.go` | SubSource API client + `subtitleProvider` implementation |
| `imdb.go` | IMDB suggestion API; `discoverIMDBID`, `fetchIMDBSuggestions`, `IMDBSuggestion` |
| `nfo.go` | Kodi/Jellyfin `.nfo` parser (`parseNFO`, `nfoData`, `findNFO`, `parseMediaNFO`); extracts IMDB id, year, airing status at scan time |
| `server_nfo.go` | `GET /api/media/{id}/nfo` — parsed metadata + raw XML for the viewer modal |
| `server_retry.go` | `GET /api/retry-queue` (queue with server-computed `next_due`/`due`/`terminal`) + `POST /api/files/{id}/rearm` |
| `ui.go` | `//go:embed web` + hot-reload SSE for dev |

### Database (`data/subtitles.db`)

Stored in `data/` next to the binary by default. Override with `DB_PATH` env var (used by Docker to point at the mounted volume).

- `media(id, path, name, type, imdb_id, last_scanned, scan_sig, nfo_path, year, air_status, added_at)` — one row per movie/series folder. `nfo_path`/`year`/`air_status` are populated from the folder's `.nfo` during scan (`air_status` = series Continuing/Ended). `added_at` is set once, on first insert, and never updated — the basis for "new since last seen".
- `files(id, media_id, path, season, episode, has_subtitle, subtitle_name, sub_attempts, sub_last_attempt, sub_last_outcome, sub_retry_at, sub_deferrals, last_seen, added_at)` — one row per video file. `added_at` (insert-only) marks when an episode first appeared, driving the per-show "+N new" episode badge. `sub_*` is the retry-queue state: attempts, last failure (RFC3339 UTC), its outcome (`none`/`error`), a deferral override and the count of deferrals in a row; a manual subtitle delete resets them.
- `settings(key, value)` — provider credentials, order, toggles, and `library_seen_at` (the "seen everything up to here" timestamp for new-item detection). A stored `provider_order` predating a catalog provider is migrated on read: `normalizeProviderOrder` (`server_settings.go`) appends any missing known provider, so adding one never requires touching existing installations.

### Incremental scanning

`scanner.go` skips folders whose contents are unchanged since the last scan. Each media folder stores a directory signature in `media.scan_sig`:

- **Movie:** the folder's own mtime (changes when a video/subtitle is added or removed).
- **Series:** a composite of every season folder's name + mtime (the show-root mtime alone misses episode-level changes one level down), prefixed with `seriesSigVersion`; raise it when episode numbering changes so every folder is re-read once.

On rescan, `scanEntryFS` computes the current signature and, if it matches `scan_sig`, returns `skipped` without reading the (network-bound) folder contents. Skipped folders still have their known file paths re-marked as "seen" via `loadPriorScanState` so `pruneStale` doesn't delete them. The signature relies on the filesystem updating directory mtime on entry add/remove (standard POSIX / CIFS / NFS behavior).

Subtitle sidecars are detected from the directory listing (`dirEntryNameSet` + `subtitleNameFor`), not per-file `os.Stat` calls — important over SMB/NFS where each stat is a round-trip.

Scan worker count has an I/O-bound floor (`max(NumCPU*2, 16)`) independent of the download-oriented `workers` setting, since scan workers spend most of their time blocked on filesystem round-trips.

### Subtitle provider interface

```go
type subtitleProvider interface {
    Name() string
    Open() error
    Close()
    // On failure the outcome is "error" (a call or download failed) or
    // "none" (the providers simply had nothing usable).
    FetchSubtitle(videoPath, show string, keywords []string, imdbID, mediaType string, printMu *sync.Mutex) (bool, string)
    SearchSubtitles(videoPath, show string, keywords []string, imdbID, mediaType string) ([]SubtitleCandidate, error)
    DownloadCandidate(handle, videoPath string) (string, error)
}
```

`FetchSubtitle` is used by the auto-fetch path (stops at first success). `SearchSubtitles` + `DownloadCandidate` power the interactive picker modal.

Download tokens use the format `"provider:handle"` (e.g. `"subdl:/subtitle/abc.zip"`, `"opensubtitles:12345"`), keeping the frontend opaque to provider internals.

### IMDB ID caching

During a scan, if the media folder has an `.nfo`, its IMDB id (from `<imdbid>` / `<imdb_id>`, or `<id>` only when `tt`-prefixed) seeds `media.imdb_id` when empty — offline and exact, so no API guess is needed. When there's no NFO, `discoverIMDBID` (IMDB suggestion API) is the fallback and is called at most once per media entry; the result is stored in `media.imdb_id` and reused on all subsequent fetches. Users can override it via the IMDB picker (`PUT /api/media/{id}/imdb`). The column is never overwritten during a rescan.

### New-since-last-seen detection

Both `upsertMedia` and `upsertFile` write `added_at` only on the initial INSERT (never in the `ON CONFLICT` update), so it records when an entry first appeared — via either the scanner or the fsnotify watcher, since both funnel through those helpers. A `library_seen_at` timestamp in `settings` is the "seen up to here" pointer, seeded to now on first migration (so a pre-existing library — whose rows have an empty `added_at` after the `ALTER TABLE` — is never flagged; only genuinely new additions afterward are). `/api/report` computes `is_new` (media added after the pointer) and `new_episodes` (count of files added after it) with a lexical `added_at > library_seen_at` compare (safe because timestamps are fixed-format RFC3339 Zulu). The frontend shows a "New" / "+N new episodes" marker on title rows, a Library banner counting titles with new files (with "Show them" and **Mark all as seen**), and "Recently added" / "New first" sorts; **Mark all as seen** (`POST /api/seen`) advances the pointer to now, clearing the markers. On a brand-new (empty) DB the first scan flags the whole library once — a one-time baseline the user clears with Mark all seen.

### Key API routes

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/report` | Full media + file list with subtitle status (incl. `year`, `air_status`, `has_nfo`, `is_new`, `new_episodes`) |
| `GET` | `/api/retry-queue` | Retry-queue items (attempts, last attempt, outcome, `next_due`, `due`, `terminal`) |
| `POST` | `/api/files/{id}/rearm` | Grant one more attempt, due at the next sweep (409 if the file has a subtitle) |
| `POST` | `/api/seen` | Advance `library_seen_at` to now — clears all NEW markers ("Mark all seen") |
| `GET` | `/api/media/{id}/nfo` | Parsed NFO metadata + raw XML for the viewer modal |
| `POST` | `/api/scan` | Trigger FS scan |
| `GET` | `/api/scan/status` | Scan progress |
| `POST` | `/api/fetch/media/{id}` | Fetch all missing subtitles for a media entry |
| `POST` | `/api/fetch/season/{id}/{season}` | Fetch missing subtitles for one season |
| `POST` | `/api/fetch/file/{id}` | Fetch subtitle for one file |
| `POST` | `/api/search/file/{id}` | Return all candidates from all providers (picker) |
| `POST` | `/api/download/file/{id}` | Download a specific candidate by token |
| `DELETE` | `/api/subtitle/{id}` | Delete subtitle file + clear DB |
| `GET` | `/api/imdb/search?q=` | Search IMDB suggestions |
| `PUT` | `/api/media/{id}/imdb` | Persist user-chosen IMDB ID |
| `GET` | `/api/settings` | Get provider settings |
| `POST` | `/api/settings` | Save provider settings |
| `GET` | `/api/export` | Download settings + IMDB IDs as JSON |
| `POST` | `/api/import` | Apply exported JSON; matches IMDB IDs by media name |

### Rate limiting

OpenSubtitles: searches and episode-guide requests from all workers go through one gate, starting at least 300 ms apart (the API allows 5 a second); HTTP 429/502/503/504 retries a search once after 10 s while the others wait.

SubDL / Wyzie: a 429 whose body marks a **daily** quota (subdl `daily_limit`; wyzie `reset_at` / "Daily request limit") blocks that provider for the rest of the day — until wyzie's `reset_at`, else next 00:00 UTC — logged once; later searches skip the HTTP call instead of retrying into a limit that cannot reset yet (`src/cooldown.go`). Burst 429s and wyzie 403/503 keep the old single 3 s / 5 s retry. The blocked state lives on the cached provider instance (`server.go` `subdlProv`/`wyzieProv`), so it survives across hourly batches; saving a new API key evicts the cache.

Wyzie: every request (search or download) goes through one gate on the cached provider, starting at least 1 s after the previous one across all fetch workers. Auto-fetch tries up to three distinct download links, best match first; a download answering 404 "No subtitles found" (a dead link) lets the next one try, and only those dead links leave the outcome at "none". Any other download failure stops at once as "error". Wyzie's AI translations (`machine`/`ai: true`, served from `/translate`) are dropped from every search, so neither auto-fetch nor the picker uses them.

SubDL counts searches (`api.subdl.com`) and downloads (`dl.subdl.com`, 50 a day on a free key) separately, so each has its own gate and daily blocker. After `api_download_limit_exceeded` searches go on: a file without a match is settled, one with a match ends as "quota" and waits for the reset.

SubSource: every request (search or download) goes through one gate on the cached provider, at least 1 s apart (60 a minute on a free key, 7,200 a day). A daily 429 blocks until the next 00:00 UTC; a burst 429 pauses the gate for its `Retry-After` (60 s fallback). Its search is season-level — one entry per season, no episode parameter — so the episode is matched inside the ZIP: packs name members `Show.EpNN...srt`, a token `parseEpisodeRef` deliberately does not read, hence `extractSubsourceSRT`'s local member matcher. Text searches (no IMDb id) are filtered client-side to titles containing the show name, because SubSource's are fuzzy.

SubDL answers `status:false` with "can't find movie or tv" for a title it doesn't have; that is an empty result, so the next query variant (episode title, then show name) still runs and the outcome can be "none".

### Retry queue

Failed fetches are recorded per file (`sub_attempts`, `sub_last_attempt`, `sub_last_outcome` at the `fetchSubtitlesForFiles` chokepoint) and re-attempted by `sweepRetryable` after each hourly auto-scan with an escalating backoff — 24 h, 72 h, 7 d, 14 d, 30 d — then go terminal at 6 attempts. A check where a provider failed (quota, timeout, 5xx) earns no attempt but a deferral (1 h, then 6 h); after `deferralsBeforeAttempt` (4) deferrals in a row the next failed check spends an attempt instead and the run restarts, so a provider that never recovers can't keep a file off the backoff schedule. Deleting a subtitle by hand re-arms the file (the delete handler resets the columns), so a removed subtitle is never auto-refetched. Missing → Automatic retries (`#/retry`, `src/web/js/screens/retry.js`) shows the queue and re-arms per file or all terminal files for the next sweep; there is no immediate fetch. Design: `docs/superpowers/specs/2026-12-12-retry-queue-design.md`; plan: `docs/superpowers/plans/2026-12-12-retry-queue.md`; UI: `docs/superpowers/specs/2026-12-13-retry-queue-ui-design.md`.
