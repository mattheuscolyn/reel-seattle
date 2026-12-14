# Daily Showtime Scraping System

This system automatically scrapes showtimes from indie theaters and AMC theaters daily, preserving historical data and tracking newly announced movies.

## Files Overview

### Core Scripts
- `webscrapetheaters.py` - Thin CLI wrapper that writes `public/indieshowtimes.csv` via SIFF, Beacon, NWFF, Central Cinema, and Grand Illusion adapters
- `reel_seattle/adapters/siff.py` - SIFF cinema source adapter
- `reel_seattle/adapters/beacon.py` - The Beacon source adapter
- `reel_seattle/adapters/nwff.py` - Northwest Film Forum production adapter (Option C logs)
- `reel_seattle/adapters/central_cinema.py` - Central Cinema production adapter (Option C logs; scheduled)
- `reel_seattle/adapters/grand_illusion.py` - Grand Illusion programmer/presenter adapter (Option C; multi-venue partner theaters; scheduled)
- `amc_logger.py` - Thin CLI wrapper that writes `public/showtimes.csv` via the AMC adapter
- `reel_seattle/adapters/amc.py` - AMC API source adapter (all currently announced future showtimes, allowlist, legacy CSV conversion). Collection horizon is not the public 14-day viewing window; see [docs/amc-all-announced-showtimes.md](docs/amc-all-announced-showtimes.md).
- `daily_processor.py` - Processes and consolidates daily data
- `run_daily_scraping.py` - Master script that runs everything

### Data Files (created automatically)
- `public/showtimes.csv` - Latest AMC showtimes
- `public/indieshowtimes.csv` - Latest indie theater showtimes (legacy processor input fallback)
- `data/daily_logs/YYYY-MM-DD_amc.json` - Normalized raw AMC adapter scrape log (processor JSON-first input; preserves all announced future AMC showtimes; P-18A expands optional `record.attributes` fields — see [docs/amc-showtimes-raw-capture.md](docs/amc-showtimes-raw-capture.md) and [docs/amc-all-announced-showtimes.md](docs/amc-all-announced-showtimes.md))
- `data/daily_logs/YYYY-MM-DD_siff.json` - Normalized raw SIFF adapter scrape log
- `data/daily_logs/YYYY-MM-DD_beacon.json` - Normalized raw Beacon adapter scrape log
- `data/daily_logs/YYYY-MM-DD_nwff.json` - Option C NWFF scrape log (contract + mapping + `records[]`)
- `data/daily_logs/YYYY-MM-DD_central_cinema.json` - Option C Central Cinema scrape log (contract + mapping + `records[]`)
- `data/daily_logs/YYYY-MM-DD_grand_illusion.json` - Option C Grand Illusion scrape log (programmer source; partner `theater_id`s)
- `data/history/showtimes_history_parts/` - **Canonical** compressed history, with a checksum manifest (not shipped to GitHub Pages). The hydrated CSV includes nullable `source_showtime_id`.
- `public/data/showtimes_current.json` - Lean normalized showtimes for today through today + 14 days (emitted by `daily_processor.py`; loaded by the React app). This is the **public viewing horizon**. AMC collection/history may contain farther-future rows that this file intentionally omits.
- `public/data/pipeline_report.json` - Daily pipeline observability report with per-source freshness (emitted by `daily_processor.py`)
- `public/data/movies_announcements.csv` - Track when movies were first announced
- `public/data/newly_announced.csv` - Movies announced in last 7 days
- `public/data/newly_added_current.json` - Frontend-safe JSON slice of recently announced film+theater pairs in the current showtimes window (emitted by `daily_processor.py`)

**Archive locations:** canonical history is `data/history/showtimes_history_parts/`. Per-scrape JSON logs are `data/daily_logs/YYYY-MM-DD_{source}.json`. The obsolete `public/data/daily_logs/` legacy CSV archive is no longer written or committed.
- `data/theaters.json` - **Canonical** theater definitions (edit this file)
- `public/data/theaters.json` - Deployed copy of the registry (synced from `data/theaters.json` by `daily_processor.py`)
- `schema/theaters/v1.0.0.json` - JSON Schema for the registry
- `schema/showtime/v1.0.0.json` - Stub schema for future normalized showtime records
- `schema/showtimes_current/v1.0.0.json` - JSON Schema for `public/data/showtimes_current.json`
- `schema/pipeline_report/v1.0.0.json` - JSON Schema for `public/data/pipeline_report.json`
- `schema/newly_added_current/v1.0.0.json` - JSON Schema for `public/data/newly_added_current.json`

Scrapers use source adapters under `reel_seattle/adapters/` with legacy CSV writers and normalized JSON daily logs under `data/daily_logs/`. The daily processor prefers today's per-source JSON logs when present and falls back to legacy CSV (`public/showtimes.csv`, `public/indieshowtimes.csv`) when absent.

## How It Works

### Daily Process
1. **Scrape indie theaters** - Runs `webscrapetheaters.py`
2. **Scrape AMC theaters** - Runs `amc_logger.py` 
3. **Process data** - Runs `daily_processor.py`
   - Compares new data with historical data
   - Preserves all historical records
   - Tracks when movies were first announced
   - Writes JSON scrape logs under `data/daily_logs/`

### Data Preservation
- **New showtimes**: Added with `first_seen_date = today`
- **Existing showtimes**: Updated with `last_updated = today`
- **Missing showtimes**: Kept in historical data (not deleted)
- **Past showtimes**: Never modified

### New Movie Tracking
- Tracks when each movie was first announced at each theater
- `public/data/newly_announced.csv` contains movies announced in last 7 days
- `public/data/newly_added_current.json` contains the same recent announcements as canonical JSON for the React app (intersected with the current 14-day showtimes window)
- Perfect for "newly announced movies" website features

**Deploy follow-up (after React consumes `newly_added_current.json`):** stop copying `movies_announcements.csv` to `dist/` via `vite.config.js` (it is ~512 KB and not needed in the browser). Consider whether `newly_announced.csv` should remain deployed or become repo-only for debugging.

### Theater registry (authored)

## Python environment

Runtime and development dependencies are pinned in `requirements.txt` and `requirements-dev.txt`.

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt
pytest
```

### Continuous integration and deploy

**CI** (`.github/workflows/ci.yml`) runs on every push and pull request to `main`:

| Job | Checks |
|-----|--------|
| Python tests | `pytest` (adapters, processor, schemas) |
| Frontend | `npm run test:frontend`, `npm run build`, `node scripts/check_dist_artifacts.mjs` |

**Deploy** (`.github/workflows/deploy.yml`) builds the site and publishes `dist/` to GitHub Pages. It runs the same frontend build and artifact guard before deploy.

The artifact guard verifies **`dist/`** contains:

- `404.html` (SPA deep-link fallback)
- `data/showtimes_current.json`, `data/pipeline_report.json`, `data/theaters.json`
- `marathon/index.html` (static redirect stub for legacy `/marathon/` bookmarks)

and forbids shipping **`dist/data/showtimes_history.csv`** or **`dist/data/daily_logs/`**. Total **`dist/data/`** size must stay under 5 MB.

CI does not run scrapers and does not require secrets. Use these checks for branch protection.

Processor golden fixture tests live in `tests/golden/test_processor.py` with CSV fixtures under `tests/fixtures/processor/`. They run fully offline in temporary directories and do not read or write production history or scrape files.

Indie adapter fixture tests live in `tests/adapters/test_siff.py`, `tests/adapters/test_beacon.py`, and `tests/adapters/test_indie_legacy.py` with HTML fixtures under `tests/fixtures/adapters/`.

Normalized raw JSON scrape log tests live in `tests/adapters/test_scrape_log.py`. Processor JSON-first input tests live in `tests/test_daily_processor_scrape_input.py`.

### JSON schema validation

`reel_seattle/validate.py` validates authored and generated JSON against schemas in `schema/`:

| Document | Schema | When validated |
|----------|--------|----------------|
| `data/theaters.json` | `schema/theaters/v1.0.0.json` | Before emitting `showtimes_current.json` |
| `public/data/showtimes_current.json` | `schema/showtimes_current/v1.0.0.json` | Before writing the file in `daily_processor.py` |
| `public/data/pipeline_report.json` | `schema/pipeline_report/v1.0.0.json` | Before writing the file in `daily_processor.py` |

Validation failures raise `SchemaValidationError` with the schema path and JSON pointer (e.g. `$.showtimes.0.date`) so GitHub Actions logs are actionable.

## Running Manually

### Single Run
```bash
python run_daily_scraping.py
```

### Individual Scripts
```bash
# Just indie theaters
python webscrapetheaters.py

# Just AMC theaters  
python amc_logger.py

# Just process data
python daily_processor.py
```

## Automated Daily Execution

### GitHub Actions (Recommended)
- Automatically runs daily at 6 AM UTC (10 PM PST)
- Requires `AMC_API_KEY` secret in repository settings
- Commits updated data files automatically

### Local Cron Job (Alternative)
```bash
# Add to crontab
0 6 * * * cd /path/to/project && python run_daily_scraping.py
```

## Theater Registry

`data/theaters.json` is the single source of truth for which venues Reel Seattle supports. Each entry describes one physical location (or distinct SIFF screen venue), not a scrape source.

**The registry defines the intended product footprint.** `amc_logger.py` fetches AMC theatres within a 50-mile (Puget Sound metro) radius of Seattle, then **filters to enabled AMC registry entries only** (`source == "amc"` and `enabled == true`). This radius retains every enabled registry theater (all within ~16 miles) and the intentionally disabled Kitsap/Lakewood matches (within ~32 miles), while excluding out-of-region AMCs such as Portland, Vancouver WA, Spokane, and Burlington/Cascade Mall (~60 miles). Disabled registry theaters (Kitsap, Lakewood) and out-of-scope locations omitted from the registry are skipped. Historical rows for those theaters remain in `showtimes_history.csv`; only future scrape output is limited.

### Editing the registry

1. Change **`data/theaters.json`** only.
2. Run **`python daily_processor.py`** (or wait for the daily workflow) to sync **`public/data/theaters.json`** automatically.
3. Bump `updated_at` to the edit date.
4. Do not change `id` values after showtimes reference them—they are permanent.

### Theater fields

| Field | Purpose |
|-------|---------|
| `id` | Stable kebab-case key (e.g. `amc-pacific-place-11`). Used in future `theater_id` columns and JSON showtimes. |
| `name` | Canonical display name. Must match what should appear in the app and in normalized data. |
| `aliases` | Alternate strings from scrapers or legacy CSV rows. Used for case-insensitive matching when resolving a raw theater name to an `id`. |
| `source` | Which adapter ingests this theater: `amc`, `siff`, or `beacon`. Multiple theaters may share a source (all SIFF venues use `siff`). |
| `source_external_id` | Vendor ID for API calls. **AMC only** for now—set to the AMC API theatre id when known; `null` is a valid placeholder until populated. |
| `enabled` | When `false`, the AMC scraper skips this theater. Other pipeline steps may also skip it in future PRs. |
| `type` | `chain` (multiplex), `indie`, `rep` (repertory/arthouse), or `festival`. For UX and filtering later. |

Optional fields (`city`, `neighborhood`, `timezone`) support future map and “near me” features and do not affect scraping today.

### Currently registered theaters (13)

**AMC — enabled, Seattle metro core (7):** Pacific Place 11, Oak Tree 6, Factoria 8, Alderwood Mall 16, Southcenter 16, Kent Station 14, Woodinville 12.

**AMC — disabled, optional greater Puget Sound (2):** Kitsap 8 (Bremerton), Lakewood Mall 12 (Tacoma area). Set `enabled` to `true` to include in a future Puget Sound expansion.

**SIFF — enabled (3):** Cinema Downtown, Cinema Uptown, Film Center.

**Indie — enabled (2):** The Beacon; Northwest Film Forum.

AMC locations that appeared in historical scrapes but are **not** in the registry (e.g. Progress Ridge, Vancouver Mall, Corvallis, Kennewick, River Park Square) were outside the Reel Seattle product scope and were intentionally omitted—not disabled—because they are not plausible extensions of a Seattle-focused app. The AMC scraper no longer collects new showtimes for them.

### AMC allowlist (PR 11) and adapter (PR 15)

`amc_logger.py` delegates to `reel_seattle/adapters/amc.py`, which reads `data/theaters.json` and only writes showtimes for **enabled AMC** entries. The adapter returns structured `RawShowtime` records internally; the CLI converts them to the legacy CSV shape expected by `daily_processor.py`.

### Indie adapters (PR 16) and normalized raw JSON logs (PR 17)

`webscrapetheaters.py` delegates to the independent-source adapters (`siff`, `beacon`, `nwff`, `central_cinema`, `grand_illusion`, `tasveer`, `anderson_school`, `stg`, `majestic_bay`). Each adapter soft-fails on its own. SIFF and Beacon write normalized JSON daily logs; the others write Option C envelopes under `data/daily_logs/YYYY-MM-DD_{source}.json`. The CLI still appends combined records to the legacy indie CSV (`public/indieshowtimes.csv`). See "Tasveer, Anderson School, STG, and Majestic Bay" below for the four newest sources.

Venues not listed in `data/theaters.json` are not ingested. STG rows keep `source=stg` at the physical venue (Paramount Theatre, The Moore Theatre, or The 5th Avenue Theatre); there is no generic STG theater.

`daily_processor.py` reads today's JSON logs first when present; missing JSON falls back to CSV. Malformed JSON raises a clear error and does not silently fall back. A request or structural failure is `restate_safe: false` with an error string, which is distinct from a successful scrape that found zero showtimes (`valid_empty`).

### Tasveer, Anderson School, STG, and Majestic Bay

| Source key | Daily log | Theater id | How it is scraped |
|---|---|---|---|
| `tasveer` | `YYYY-MM-DD_tasveer.json` | `tasveer-film-center` | Public Indy GraphQL `POST https://filmcenter.tasveer.org/graphql` with the consumer `site-id` / `circuit-id` published in the showtimes bundle. Movie `id` is `source_film_id`. Showing `id` is `source_showtime_id`. Showing `time` is UTC and stored in `America/Los_Angeles`. |
| `anderson_school` | `YYYY-MM-DD_anderson_school.json` | `anderson-school-theater` | Public McMenamins HTML modals. Modal id `ST…` is `source_film_id`. Veezi `/purchase/{id}` in the button is `source_showtime_id`. |
| `stg` | `YYYY-MM-DD_stg.json` | `paramount-theatre`, `the-moore-theatre`, `the-5th-avenue-theatre` | Public WordPress `mec-events` JSON (`/wp-json/wp/v2/mec-events`). The HTML calendar returns 403 to non-browser clients, so this version does not scrape that HTML. MEC event `id` is `source_film_id`. A single occurrence uses that id as `source_showtime_id`; shared event ids get `{id}:{date}`. |
| `majestic_bay` | `YYYY-MM-DD_majestic_bay.json` | `majestic-bay` | Public Veezi sessions HTML at `ticketing.useast.veezi.com`. No private Veezi API token. Poster `code` is `source_film_id`. Purchase session id is `source_showtime_id`. Schema.org `VisualArtsEvent` supplies date, time, and runtime. |

Anderson identity titles drop only a terminal open-caption suffix: `(OCAP)`, `(open caption)` / `(open captions)`, or a trailing `OCAP`. The exact source title stays on `source_title`. The suffix becomes format `open caption` (`open-caption`). Titles such as `(Part II)`, `(Director's Cut)`, and `(2024)` are not stripped.

STG ingests an event only when it is a screening of an identifiable film. Silent Movie Mondays with a film title qualifies, and so does explicit screening language or a feature accompanied by organ/orchestra. Soundtrack or score concerts, talks, stage productions, and a bare Film category do not. Ambiguous events are rejected with a warning and are not stored as films. `Silent Movie Mondays: Metropolis (1927)` (colon or dash) becomes film identity `Metropolis`, with `1927` kept as year evidence and the series name in source attributes. The prefix strip is STG-specific. A qualifying film at an unmapped venue is rejected and the STG scrape is not restatement-safe.

Majestic Bay's canonical name is **Majestic Bay Theatres**. Presentation labels such as `Retro` are stored as published labels. "Selling fast" is not a format. The normalized record shape stays the Option C contract, so a later authorized Veezi API token would not change downstream rows.

Matching order for each AMC API theatre:

1. `source_external_id` when populated in the registry and present on the API record
2. Normalized canonical `name` or `aliases` (case-insensitive, whitespace-collapsed)

Unmatched or disabled theatres are skipped with a summary log line. `source_external_id` values can be populated when an `AMC_API_KEY` discovery run maps API ids to registry names; until then, name matching is used.

## Data Structure

### showtimes_history.csv

**Working path:** `data/history/showtimes_history.csv` — read and written by `daily_processor.py`. Run `python scripts/showtime_history_archive.py hydrate` before local scrapes or historical analysis. The original tracked CSV is only a migration baseline. Daily CI validates the updated CSV, packs it byte-for-byte into bounded gzip parts, saves a recovery artifact for 30 days, and commits the parts instead of the large CSV.

**Deploy:** The full history CSV is **not** copied into `dist/` or served to browsers. Canonical history remains in `data/history/showtimes_history_parts/` after the first successful archive publication. The obsolete `public/data/showtimes_history.csv` compatibility copy has been removed and is listed in `.gitignore` so it cannot be accidentally re-committed.

### showtimes_current.json

**Path:** `public/data/showtimes_current.json` — emitted at the end of `daily_processor.py` after history is saved.

This artifact contains normalized showtimes for **today through today + 14 days** (inclusive). The React app loads this file via `src/showtimesAdapter.js` (dev: `/data/showtimes_current.json`, production: `./data/showtimes_current.json`).

Top-level fields:

| Field | Purpose |
|-------|---------|
| `schema_version` | Artifact shape version (`1.0.0`) |
| `generated_at` | Build timestamp (`America/Los_Angeles`) |
| `window` | Inclusive ISO date range covered |
| `sources_included` | Adapter sources present in the window (`amc`, `siff`, `beacon`) |
| `stats` | Counts of showtimes, films, and theaters with showtimes |
| `theaters` | Registry snapshot (enabled theaters, plus any disabled theater with showtimes) |
| `films` | Deduplicated film refs keyed by `showtime_film_key` |
| `showtimes` | Normalized showtime records with stable `id` hashes |

Normalization uses `reel_seattle/normalize/` (ISO dates, 24h times, display times, runtime minutes, format tags, theater resolution). Canceled AMC showtimes are excluded. History CSV columns are unchanged.

Before writing, the emitter validates `data/theaters.json` against `schema/theaters/v1.0.0.json` and the generated artifact against `schema/showtimes_current/v1.0.0.json`. A validation failure aborts `daily_processor.py` and leaves the previous `showtimes_current.json` in place.

The artifact includes a `sources` object with per-adapter freshness (`success`, `stale`, `empty`) and `last_successful_run` dates derived from current-window showtimes or best-available history signals. `sources_included` is retained for backward compatibility.

### pipeline_report.json

**Path:** `public/data/pipeline_report.json` — emitted immediately after `showtimes_current.json`.

Summarizes the daily pipeline run: overall `status`, the current 14-day `window`, per-source counts and freshness (with `warnings` / `errors` arrays for future adapter instrumentation), `totals`, and free-form `messages`.

Source status rules (derived from the current artifact and history scan, not live adapter telemetry):

| Status | Meaning |
|--------|---------|
| `success` | Source has one or more showtimes in the current window |
| `stale` | No current-window showtimes, but matching rows exist in history |
| `empty` | No current-window showtimes and no historical evidence |
| `failed` | Reserved for detected build/validation failures (not inferred from missing scrape data) |

`last_successful_run` is the max `last_seen_at` among current-window rows when status is `success`; otherwise the latest show or `last_updated` date found in history for that source; `null` when there is no evidence.

```csv
Date,Time,Theater,Film,Runtime,isAlmostSoldOut,posterDynamic,isCanceled,premiumFormat,hasTrailers,maximumIntendedAttendance,first_seen_date,last_updated,source,theater_id,showtime_film_key,time_24h
07/11/2025,7:00 PM,SIFF Film Center,Year of the Fox,97,None,https://...,,,,,2024-01-15,2024-01-16,indie,siff-film-center,year-of-the-fox,19:00
```

**Additive keys (Phase 1, PR 10):** `theater_id` and `showtime_film_key` are normalized stable identifiers. They are resolved from `data/theaters.json` and the film title via `reel_seattle/normalize/`. Unresolved theaters (e.g. out-of-scope AMC locations omitted from the registry) or missing film titles leave these columns blank. The React app ignores them.

**Canonical time column (Phase 1, PR 18):** `time_24h` stores machine-readable `HH:MM` derived from legacy `Time` via `reel_seattle/normalize/times.py`. The legacy `Time` column remains the display value used by the current React app. Ambiguous clock values without AM/PM (for example `7:30`) leave `time_24h` blank. `showtimes_current.json` prefers `time_24h` when present and falls back to parsing `Time`.

Backfill existing history with:

```bash
python scripts/migrate_history_keys.py
python scripts/migrate_history_times.py
```

Each migration updates canonical history only.

**Null normalization (Phase 1, PR 12):** Optional history fields such as `Runtime` and `posterDynamic` are cleaned when rows are read or written. Literal sentinels (`None`, `Unknown`, `N/A`, blank) become empty strings in CSV. `showtimes_current.json` uses JSON `null` for unknown optional values (`runtime_min`, `poster_url`, metadata dates, etc.) via `reel_seattle/normalize/`.

**AMC restate:** Each scrape replaces AMC rows for **today and future** in history (dropped showtimes disappear). Past AMC days are never removed.

**Indie restate (PR 13 + P-16B + P-16H):** SIFF, Beacon, and NWFF are restated independently for **today and future**, mirroring AMC semantics. Source is inferred from the theater registry (`siff`, `beacon`, or `nwff`, not generic `indie`).

**Indie restatement safety (P-16B):** Adapters write completeness metadata on scrape-log `stats` (`restate_safe`, `scrape_status`, discovered/succeeded/failed program-page counts, structural flags). `daily_processor` restates a source only when `restate_safe` is true.

* **SIFF:** any failed discovered film/program page → `partial_failure`, `restate_safe=false` (source-wide; parsed rows remain in the log for inspection but do not replace history). Zero discovered programs without affirmative empty-listing proof is structural failure (P-20B). Occurrence-level venue/date/identity rejects also block restatement.
* **Beacon:** zero showtimes without affirmative valid-empty proof → suspicious/structural empty, `restate_safe=false`. Valid empty requires expected calendar structure, all discovered movie pages loaded, and zero showtimes.
* **NWFF:** final `restate_safe` requires contract AND mapping AND stats agreement (`reconcile_option_c_restate_safe`). Unsafe partial/non-empty results retain prior futures and never partial-insert. Safe valid empty may clear futures.
* **Legacy:** JSON logs lacking `restate_safe` are treated conservatively (block when future history exists). CSV-only fallback keeps the older empty-incoming guard.
* Restatement remains **source-wide** (not theater-slice). A failed SIFF scrape does not block a valid Beacon or NWFF restate.

Pipeline diagnostics derive warnings such as “SIFF scrape partial…” / “Beacon scrape structurally empty…” from log stats. Published `sources.*.status` / `last_successful_run` still reflect the current public artifact (stale retained rows can remain visible); incomplete scrapes do not rewrite history `last_updated`, so they do not advance that freshness signal via restatement.

**AMC restate safety guard:** JSON daily logs carry `stats.restate_safe`. A partial or failed announced-future fetch (`restate_safe=false`, theater/API errors) **skips** AMC restate even if some showtimes were parsed. CSV fallback (and a successful fetch with zero incoming future rows while history still has future AMC rows) keeps the older empty-incoming guard. See [docs/amc-all-announced-showtimes.md](docs/amc-all-announced-showtimes.md).

### movies_announcements.csv
```csv
Film,Theater,first_announced_date,last_seen_date
Year of the Fox,SIFF Film Center,2024-01-15,2024-01-16
```

### newly_announced.csv
```csv
Film,Theater,first_announced_date,last_seen_date
New Movie,AMC Pacific Place,2024-01-16,2024-01-16
```

### newly_added_current.json
```json
{
  "schema_version": "1.0.0",
  "generated_at": "2026-06-26T21:52:58-07:00",
  "days_back": 7,
  "entries": [
    {
      "showtime_film_key": "example-movie",
      "film_title": "Example Movie",
      "theater_id": "amc-pacific-place-11",
      "theater_name": "AMC Pacific Place 11",
      "first_announced_date": "2026-06-26",
      "last_seen_date": "2026-06-26"
    }
  ]
}
```

## Setup for GitHub Actions

1. **Add AMC API Key Secret**:
   - Go to repository Settings → Secrets and variables → Actions
   - Add secret named `AMC_API_KEY` with your AMC API key

2. **Enable Actions**:
   - Go to repository Settings → Actions → General
   - Enable "Allow all actions and reusable workflows"

3. **First Run**:
   - Go to Actions tab
   - Click "Daily Showtime Scraping"
   - Click "Run workflow" to test

### Manual AMC Movies audits

- **AMC IMDb Coverage Audit** — measure Movies API `imdbId` coverage. See [docs/amc-imdb-coverage-audit.md](docs/amc-imdb-coverage-audit.md).
- **AMC Movie Relationship Audit** — measure `wwmReleaseNumber` grouping across AMC movie products. See [docs/amc-wwm-release-audit.md](docs/amc-wwm-release-audit.md).

Both are `workflow_dispatch` only and do not change production data.

## Monitoring

### Check Recent Activity
- View `public/data/newly_added_current.json` for recently announced movies in the current window
- View `public/data/newly_announced.csv` for the full last-7-days announcement CSV slice
- Check `data/daily_logs/` for archived daily data
- Monitor GitHub Actions tab for execution status

### Troubleshooting
- Check individual script outputs in GitHub Actions logs
- Verify `AMC_API_KEY` secret is set correctly
- Ensure all dependencies are installed

## Benefits

- **Historical Preservation**: Never lose past showtime data
- **New Movie Tracking**: Easy to find recently announced movies  
- **Data Integrity**: Track when showtimes were added/removed
- **Scalable**: Easy to add more theaters
- **Automated**: Runs daily without manual intervention
- **Version Controlled**: All data changes tracked in Git 