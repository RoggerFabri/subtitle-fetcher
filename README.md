# subtitle-fetcher

Downloads English subtitles for a media library and exposes a web UI for browsing coverage, fetching missing subtitles, and managing provider credentials.

## Requirements

Go 1.22 or later.

## Build

```
make build
```

Or directly:

```
go build -o subtitle-fetcher ./src
```

## Modes

### Web UI (recommended)

```
./subtitle-fetcher --serve <root> [--port 8080]
```

Starts an HTTP server at `http://localhost:8080`. The UI works on desktop and phone and has three sections:

- **Library** (home): every movie and series with its subtitle coverage.
- **Missing**: only titles that still need subtitles. **Fetch all** searches every incomplete title, even those hidden by filters, two at a time. It stops after five consecutive titles without a download. A fresh install shows a two-step setup: add a provider, scan the library.
  - **Automatic retries** lists unsuccessful searches by title and season. Select a file to see its last result and schedule. A completed search with no match counts toward the six-attempt limit. Provider outages and quota limits don’t count at first: the file comes back in an hour, then every 6 hours, and after four such checks in a row the next failed one counts as an attempt, so a provider that stays down can’t keep a file retrying forever. The next automatic scan after the retry time picks the file up again. Existing attempt counts are preserved on upgrade.
  - **Queue for next check** schedules a file without spending an attempt or starting a download. You can also give all stopped files one more try together.
- **Activity** in the top bar shows the last 30 days of subtitle checks across the library, including successful downloads. Filter by result, open a run, then choose a file to see which providers were tried. If a failed check still needs a subtitle, **Retry now** searches again immediately and **Choose…** opens the picker. The original result stays in history. Open **Activity** on a title to see just that movie or series.
- **Settings**: providers (order, keys, connection test), library tools (scan, auto-scan schedule, parallel downloads, TMDB key, find IMDb ids, download details), backup (export/import), and appearance.

Library and Missing share the **All / Movies / Series** selection and the **Rows / Banners / Posters / Overview** view across tabs and reloads. Each tab remembers its own search (`/` focuses it), sort order and filters for subtitle coverage, IMDb id, NFO and new arrivals.

In any view, **Fetch** searches automatically for an incomplete movie or series. For movies, **Choose…** opens the subtitle picker instead. For series, open the title and choose a subtitle for a specific episode.

The card views take their artwork from the media folder itself — `poster.*` and `backdrop.*` files sitting next to the video, no NFO or online metadata needed. Titles without usable art get a fallback tile (initials on a colour derived from the title), and card images load lazily and fade in as they scroll into view.

Opening a title shows its seasons and episodes, lets you fetch, pick a specific subtitle from every provider, preview or delete a subtitle, set the IMDb id, and see NFO details and artwork.

Automatic searches try the episode number with each provider first. If none succeeds and OpenSubtitles found no match, the app can check its episode guide for a different number. The series IMDb ID must match and the episode title must occur exactly once in the guide. This fallback skips multi-episode videos and never renames your files. For other numbering schemes or cuts, use **Choose…** and search by hand.

Incomplete series show a single coverage bar in Library and Missing. Open a series to see coverage by season and tap a segment to jump to that season. When the segments would be too small to tap, the bar shows overall coverage instead. Select the missing count to see only episodes without subtitles, then **Show all episodes** to return to the full list.

Tap artwork to open it fullscreen. Swipe to change images, hover for arrows, or use the left and right arrow keys in fullscreen. Sets of two to five images have tappable dots. For larger sets, tap the counter to jump to an image from the thumbnail grid. Escape closes the grid or viewer.

In **Settings → Appearance**, choose a theme for this browser:
- **Dark:** Cinema, Ink, Black, Ocean, Moss, Velvet, Midnight or Aurora.
- **Light:** Daylight, Sepia, Glacier, Sakura, Sage or High contrast.
- **Match my device:** switch between Cinema and Daylight with your system.

State is persisted in `data/subtitles.db` (SQLite) relative to the binary. Override the directory with the `DB_PATH` environment variable.

### Scan only

```
./subtitle-fetcher --scan <root>
```

Walks `<root>` recursively, records every video file and its subtitle status in the database, then exits. Useful for updating the database without starting the web server.

## Working on the UI

The frontend is plain HTML, CSS and ES modules in `src/web/` with no build step. Run the binary from the repo root and it serves `src/web` from disk with hot reload.

```
make demo       # fake library + server on http://localhost:9292 (DEMO_ARGS=--large for ~1,100 titles)
make test-web   # web unit tests, needs Node 20+
```

Browser tests use the real frontend with a small, offline library. They don't need the Go server or provider keys.

```
cd test/e2e
npm ci
npx playwright install --only-shell chromium
cd ../..
make test-e2e
```

## Docker

```bash
docker-compose up --build
```

The compose file mounts your media directory at `/media` inside the container (edit the volume path in `docker-compose.yaml`) and persists the database in `./data` on the host. The container runs `--serve /media` by default.

## Security

The web UI has **no authentication** and is intended for a trusted local network only. In particular:

- Provider credentials (including your OpenSubtitles password) are stored **in plaintext** in `subtitles.db`.
- `GET /api/export` returns **all settings, including credentials, in plaintext** to any client that can reach the port.

**Do not expose this server directly to the internet.** If you need remote access, place it behind a reverse proxy that enforces authentication (and TLS), or restrict it to a VPN/LAN.

Environment variables set in the container:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | HTTP listen port |
| `DB_PATH` | `/app/data` | Directory where `subtitles.db` is stored |

On Windows, use a WSL path for network shares (e.g. `/mnt/z/Shared/Downloads`).

## Subtitle providers

Providers are tried in configured priority order; the first to return a result wins.

| Provider | Auth required | Notes |
| --- | --- | --- |
| [OpenSubtitles](https://www.opensubtitles.com) | Username + password + API key | Downloads pause when the service is overloaded or rate-limited. Daily quotas are handled separately. |
| [SubDL](https://subdl.com) | API key | Searches start at most once per second, including manual searches and connection tests. A free key allows 50 downloads a day; after that, searches go on and matches wait for the next day. |
| [Wyzie](https://sub.wyzie.io) | API key | IMDB ID required |
| [SubSource](https://subsource.net) | API key | Season-level search; the episode is matched inside the ZIP. Free key: 7,200 requests/day. |

Provider credentials, order, and enable/disable toggles are configured from the Settings tab in the web UI and stored in the database.

When a provider asks the app to wait, other providers can still find a subtitle. A temporary failure doesn’t count as a completed search with no match. Raising **Parallel downloads** won’t bypass a provider’s rate limit.

## Supported formats

**Video:** `.mkv`, `.mp4`, `.avi`, `.mov`, `.m4v`, `.wmv`  
**Subtitles detected:** `.srt`, `.ass`, `.ssa`, `.sub`
