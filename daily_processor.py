import csv
import json
import os
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from reel_seattle.history_keys import enrich_history_row_keys, load_theater_index
from reel_seattle.history_nulls import normalize_history_optional_fields
from reel_seattle.history_times import enrich_history_row_time
from reel_seattle.normalize import resolve_theater
from reel_seattle.service_date import service_date
from reel_seattle.source_freshness import PAUSED_SOURCES
from reel_seattle.adapters.scrape_log import (
    DEFAULT_DAILY_LOGS_DIR,
    ScrapeLogError,
    daily_log_path,
    load_scrape_daily_log,
    raw_showtimes_to_legacy_rows,
)
from reel_seattle.adapters.indie_completeness import (
    is_indie_restate_allowed,
    reconcile_option_c_restate_safe,
)

INDIE_RESTATE_SOURCES = (
    "siff",
    "beacon",
    "nwff",
    "central_cinema",
    "grand_illusion",
    "tasveer",
    "anderson_school",
    "stg",
    "majestic_bay",
    "wflm",
)
OPTION_C_RESTATE_SOURCES = frozenset(
    {
        "nwff",
        "central_cinema",
        "grand_illusion",
        "tasveer",
        "anderson_school",
        "stg",
        "majestic_bay",
        "wflm",
    }
)

HISTORY_FIELDNAMES = [
    "Date",
    "Time",
    "Theater",
    "Film",
    "Runtime",
    "isAlmostSoldOut",
    "posterDynamic",
    "isCanceled",
    "premiumFormat",
    "hasTrailers",
    "maximumIntendedAttendance",
    "first_seen_date",
    "last_updated",
    "source",
    "theater_id",
    "showtime_film_key",
    "time_24h",
    "source_film_id",
    "source_title",
    "source_showtime_id",
    "ticket_url",
    "source_film_url",
    "identity_title",
    "release_year",
    "program_series",
]

HISTORY_PATH = Path("data/history/showtimes_history.csv")


def parse_history_date(date_str: str):
    try:
        month, day, year = map(int, date_str.split("/"))
        return datetime(year, month, day).date()
    except (ValueError, AttributeError):
        return None


def normalize_history_row(row: dict) -> dict:
    normalized = {key: row.get(key, "") for key in HISTORY_FIELDNAMES}
    normalize_history_optional_fields(normalized)
    return normalized


def is_amc_history_row(row: dict) -> bool:
    if row.get("source", "").strip().lower() == "amc":
        return True
    return row.get("Theater", "").strip().startswith("AMC ")


def count_future_amc_history_rows(history_data, today_date) -> int:
    """Count AMC history rows on or after *today_date*."""
    return sum(
        1
        for row in history_data
        if is_amc_history_row(row)
        and (show_date := parse_history_date(row.get("Date", ""))) is not None
        and show_date >= today_date
    )


def count_future_scrape_rows(scrape_rows, today_date) -> int:
    """Count scrape rows on or after *today_date*."""
    return sum(
        1
        for row in scrape_rows
        if (show_date := parse_history_date(row.get("Date", ""))) is not None
        and show_date >= today_date
    )


def resolve_indie_row_source(row: dict, theater_index) -> str | None:
    """Map a row to an indie restatement source.

    Prefer an explicit known history/scrape ``source`` so programmer sources
    (e.g. Grand Illusion at a partner venue) are not misclassified as the
    venue's native theater-registry source. Fall back to the theater registry
    only for legacy rows that lack a usable source stamp.
    """
    raw_source = str(row.get("source", "")).strip().casefold()
    if raw_source in INDIE_RESTATE_SOURCES:
        return raw_source

    resolution = resolve_theater(row.get("Theater", ""), theater_index)
    if resolution is not None:
        entry = theater_index.theaters_by_id.get(resolution.theater_id)
        if entry is not None:
            source = entry.get("source")
            if source in INDIE_RESTATE_SOURCES:
                return str(source)
    return None


def is_indie_source_history_row(row: dict, source: str, theater_index) -> bool:
    return resolve_indie_row_source(row, theater_index) == source


def count_future_indie_source_history_rows(
    history_data, source: str, theater_index, today_date
) -> int:
    return sum(
        1
        for row in history_data
        if is_indie_source_history_row(row, source, theater_index)
        and (show_date := parse_history_date(row.get("Date", ""))) is not None
        and show_date >= today_date
    )


def count_future_indie_source_scrape_rows(
    scrape_rows, source: str, theater_index, today_date
) -> int:
    return sum(
        1
        for row in scrape_rows
        if (show_date := parse_history_date(row.get("Date", ""))) is not None
        and show_date >= today_date
        and resolve_indie_row_source(row, theater_index) == source
    )


def read_csv(filename):
    """Read CSV file and return list of dictionaries"""
    if not os.path.exists(filename):
        return []
    
    with open(filename, 'r', encoding='utf-8') as file:
        reader = csv.DictReader(file)
        return list(reader)

def save_csv(filename, data, fieldnames=None):
    """Save data to CSV file"""
    if not data:
        return

    path = Path(filename)
    if path.parent != Path("."):
        path.parent.mkdir(parents=True, exist_ok=True)

    columns = fieldnames or list(data[0].keys())
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(data)


def add_new_showtime(showtime, history_data, today, source, theater_index):
    """Add new showtime with first_seen_date.

    Preserve current-run auditorium metadata in memory without widening the
    196 MB canonical history CSV. AMC today+future rows are restated from the
    raw daily log on every successful run before current JSON is emitted.
    """
    new_showtime = normalize_history_row(showtime)
    auditorium = str(showtime.get("auditorium", "")).strip()
    if auditorium:
        new_showtime["auditorium"] = auditorium
    new_showtime["first_seen_date"] = today
    new_showtime["last_updated"] = today
    new_showtime["source"] = source
    enrich_history_row_keys(new_showtime, theater_index, log_warnings=True)
    enrich_history_row_time(new_showtime, log_warnings=True)
    history_data.append(new_showtime)


def _track_movie_announcement(showtime, today, announcements_data):
    if not movie_exists_in_announcements(
        showtime["Film"], showtime["Theater"], announcements_data
    ):
        add_new_movie_announcement(
            showtime["Film"], showtime["Theater"], today, announcements_data
        )
    else:
        update_movie_last_seen(
            showtime["Film"], showtime["Theater"], today, announcements_data
        )


def _log_scrape_json_messages(result, *, source: str) -> None:
    for message in result.warnings:
        print(f"  Warning ({source} JSON): {message}")
    for message in result.errors:
        print(f"  Error ({source} JSON): {message}")


def resolve_amc_scrape_rows(
    run_date_iso: str,
    csv_path: str | Path,
    *,
    logs_dir: Path | str = DEFAULT_DAILY_LOGS_DIR,
) -> tuple[list[dict], str, str, dict | None]:
    """Return AMC scrape rows, input label, input kind, and scrape stats.

    Stats are present for JSON daily logs. CSV fallback returns ``None`` stats
    so restatement uses the legacy empty-incoming guard only.
    """
    json_path = daily_log_path(run_date_iso, "amc", logs_dir=logs_dir)
    if json_path.exists():
        result = load_scrape_daily_log(json_path)
        _log_scrape_json_messages(result, source="amc")
        rows = raw_showtimes_to_legacy_rows("amc", result.records)
        stats = dict(result.stats) if isinstance(result.stats, dict) else {}
        if result.errors:
            stats.setdefault("error_count", len(result.errors))
        return rows, str(json_path), "json", stats

    csv_file = str(csv_path)
    if not Path(csv_file).exists():
        return [], csv_file, "csv", None
    return read_csv(csv_file), csv_file, "csv", None


def is_amc_restate_allowed(
    *,
    input_kind: str,
    stats: dict | None,
    existing_future: int,
    incoming_future: int,
) -> tuple[bool, str | None]:
    """Decide whether AMC history today+future rows may be replaced."""
    if input_kind == "json" and stats is not None:
        if stats.get("restate_safe") is False:
            return False, (
                "scrape marked restate_safe=false "
                "(partial or failed announced-future fetch). "
                "Existing future AMC history preserved."
            )
        error_count = int(stats.get("error_count") or 0)
        theaters_failed = int(stats.get("theaters_failed") or 0)
        if error_count > 0 or theaters_failed > 0:
            return False, (
                f"scrape reported errors (error_count={error_count}, "
                f"theaters_failed={theaters_failed}). "
                "Existing future AMC history preserved."
            )
    if existing_future > 0 and incoming_future == 0:
        return False, (
            f"incoming AMC scrape has 0 future rows, but history has "
            f"{existing_future} AMC future rows. Existing future AMC history preserved."
        )
    return True, None


def resolve_indie_source_scrape_rows(
    source: str,
    run_date_iso: str,
    csv_path: str | Path,
    theater_index,
    *,
    logs_dir: Path | str = DEFAULT_DAILY_LOGS_DIR,
) -> tuple[list[dict], str, str, dict | None]:
    """Return indie source scrape rows, input label, input kind, and scrape stats.

    Stats are present for JSON daily logs (may be empty dict). CSV fallback returns
    ``None`` stats so restatement uses the legacy empty-only guard.
    """
    if source not in INDIE_RESTATE_SOURCES:
        raise ValueError(f"unsupported indie source: {source}")

    json_path = daily_log_path(run_date_iso, source, logs_dir=logs_dir)
    if json_path.exists():
        try:
            payload = json.loads(Path(json_path).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, TypeError):
            payload = None
        result = load_scrape_daily_log(json_path)
        _log_scrape_json_messages(result, source=source)
        rows = raw_showtimes_to_legacy_rows(source, result.records)
        stats = dict(result.stats) if isinstance(result.stats, dict) else {}
        if source in OPTION_C_RESTATE_SOURCES and isinstance(payload, dict):
            reconciled = reconcile_option_c_restate_safe(payload)
            if reconciled is not None:
                stats["restate_safe"] = reconciled
                if not reconciled:
                    stats.setdefault("stale_retention_recommended", True)
        return rows, str(json_path), "json", stats

    csv_file = str(csv_path)
    if not Path(csv_file).exists():
        return [], csv_file, "csv", None

    filtered = [
        row
        for row in read_csv(csv_file)
        if resolve_indie_row_source(row, theater_index) == source
    ]
    return filtered, f"{csv_file} ({source} filter)", "csv", None


def process_indie_csv_data(
    csv_file,
    history_data,
    announcements_data,
    today,
    theater_index,
    *,
    today_date=None,
    run_date_iso: str | None = None,
    logs_dir: Path | str = DEFAULT_DAILY_LOGS_DIR,
):
    """
    Restate SIFF, Beacon, NWFF, and Central Cinema showtimes for today and future
    from the latest scrape. Each indie source is restated independently with its
    own safety guard. Past rows are never removed.

    Restatement proceeds only when the scrape is restatement-safe (JSON completeness
    metadata) or, for legacy CSV-only input, when the historical empty-incoming
    guard passes. Incomplete / structurally empty JSON scrapes preserve existing
    future rows even when some showtimes were parsed. Option C sources (NWFF,
    Central Cinema) use final ``restate_safe`` (contract AND mapping AND stats).
    """
    today_date = today_date or date.fromisoformat(today)
    run_date_iso = run_date_iso or today

    for source in INDIE_RESTATE_SOURCES:
        if source in PAUSED_SOURCES:
            # Historical observations remain intact; public emission hides this
            # intentionally paused source regardless of stale retention.
            print(f"  {source}: intentionally paused; skipping restatement")
            continue
        current_data, input_label, input_kind, scrape_stats = resolve_indie_source_scrape_rows(
            source,
            run_date_iso,
            csv_file,
            theater_index,
            logs_dir=logs_dir,
        )
        if input_kind == "json":
            print(f"  Using JSON scrape input for {source}: {input_label}")
        else:
            print(f"  Using CSV scrape input for {source}: {input_label}")

        existing_future = count_future_indie_source_history_rows(
            history_data, source, theater_index, today_date
        )
        incoming_future = count_future_indie_source_scrape_rows(
            current_data, source, theater_index, today_date
        )

        allowed, skip_reason = is_indie_restate_allowed(
            input_kind=input_kind,
            stats=scrape_stats,
            existing_future=existing_future,
            incoming_future=incoming_future,
        )
        if source in {"wflm", "grand_illusion"} and input_kind != "json":
            continue  # Never restate these sources without completeness metadata.
        if (
            not allowed and source == "wflm" and input_kind == "json"
            and (scrape_stats or {}).get("scrape_status") == "partial_failure"
        ):
            # Some gallery cards cannot be confirmed. Ingest the trusted rows
            # without treating any absence in a partial snapshot as cancellation.
            existing = {
                row.get("source_showtime_id"): row
                for row in history_data
                if row.get("source") == source and row.get("source_showtime_id")
                and (row_date := parse_history_date(row.get("Date", ""))) is not None
                and row_date >= today_date
            }
            for showtime in current_data:
                show_date = parse_history_date(showtime.get("Date", ""))
                showing_id = showtime.get("source_showtime_id")
                if not showing_id or show_date is None or show_date < today_date:
                    continue
                if resolve_indie_row_source(showtime, theater_index) != source:
                    continue
                prior = existing.get(showing_id)
                if prior is not None:
                    prior["last_updated"] = today
                else:
                    add_new_showtime(showtime, history_data, today, source, theater_index)
                    existing[showing_id] = history_data[-1]
                _track_movie_announcement(showtime, today, announcements_data)
            print("WFLM: ingested confirmed screenings from a partial gallery, retaining prior rows")
            continue
        if not allowed:
            print(f"ERROR: {source} restate skipped — {skip_reason}")
            if scrape_stats and scrape_stats.get("stale_retention_recommended"):
                print(
                    f"  Diagnostics ({source}): scrape_status="
                    f"{scrape_stats.get('scrape_status')!r} restate_safe="
                    f"{scrape_stats.get('restate_safe')!r} "
                    f"stale_retention=True"
                )
            continue

        before_count = len(history_data)
        history_data[:] = [
            row
            for row in history_data
            if not (
                is_indie_source_history_row(row, source, theater_index)
                and (show_date := parse_history_date(row.get("Date", ""))) is not None
                and show_date >= today_date
            )
        ]
        removed = before_count - len(history_data)
        print(f"  Removed {removed} {source} rows for today and future before restate")

        added = 0
        for showtime in current_data:
            show_date = parse_history_date(showtime.get("Date", ""))
            if show_date is None or show_date < today_date:
                continue
            if resolve_indie_row_source(showtime, theater_index) != source:
                continue

            add_new_showtime(showtime, history_data, today, source, theater_index)
            added += 1
            _track_movie_announcement(showtime, today, announcements_data)

        print(f"  Added {added} {source} rows (today and future) from {input_label}")


def movie_exists_in_announcements(film, theater, announcements_data):
    """Check if movie already exists in announcements"""
    for row in announcements_data:
        if row['Film'] == film and row['Theater'] == theater:
            return True
    return False


def add_new_movie_announcement(film, theater, today, announcements_data):
    """Add new movie announcement"""
    new_movie = {
        'Film': film,
        'Theater': theater,
        'first_announced_date': today,
        'last_seen_date': today
    }
    announcements_data.append(new_movie)


def update_movie_last_seen(film, theater, today, announcements_data):
    """Update last_seen_date for existing movie"""
    for row in announcements_data:
        if row['Film'] == film and row['Theater'] == theater:
            row['last_seen_date'] = today
            break


def process_amc_csv_data(
    csv_file,
    history_data,
    announcements_data,
    today,
    theater_index,
    *,
    today_date=None,
    run_date_iso: str | None = None,
    logs_dir: Path | str = DEFAULT_DAILY_LOGS_DIR,
):
    """
    Restate AMC showtimes for today and future from the latest scrape.
    Past AMC rows in history are kept for exploration.
    """
    today_date = today_date or date.fromisoformat(today)
    run_date_iso = run_date_iso or today
    current_data, input_label, input_kind, scrape_stats = resolve_amc_scrape_rows(
        run_date_iso,
        csv_file,
        logs_dir=logs_dir,
    )
    if input_kind == "json":
        print(f"  Using JSON scrape input for amc: {input_label}")
    elif not current_data and not Path(str(csv_file)).exists():
        print(f"Warning: {csv_file} not found")
        return
    else:
        print(f"  Using CSV scrape input for amc: {input_label}")

    incoming_future_count = count_future_scrape_rows(current_data, today_date)
    existing_future_amc = count_future_amc_history_rows(history_data, today_date)

    allowed, skip_reason = is_amc_restate_allowed(
        input_kind=input_kind,
        stats=scrape_stats,
        existing_future=existing_future_amc,
        incoming_future=incoming_future_count,
    )
    if not allowed:
        print(f"ERROR: AMC restate skipped — {skip_reason}")
        return

    before_count = len(history_data)
    history_data[:] = [
        row
        for row in history_data
        if not (
            is_amc_history_row(row)
            and (show_date := parse_history_date(row.get("Date", ""))) is not None
            and show_date >= today_date
        )
    ]
    removed = before_count - len(history_data)
    print(f"  Removed {removed} AMC rows for today and future before restate")

    added = 0

    for showtime in current_data:
        show_date = parse_history_date(showtime.get("Date", ""))
        if show_date is None or show_date < today_date:
            continue

        add_new_showtime(showtime, history_data, today, "amc", theater_index)
        added += 1
        _track_movie_announcement(showtime, today, announcements_data)

    print(f"  Added {added} AMC rows (today and future) from {input_label}")


def process_daily_core(
    history_data,
    announcements_data,
    *,
    indie_csv_path,
    amc_csv_path,
    today,
    theater_index,
    today_date=None,
    run_date_iso: str | None = None,
    logs_dir: Path | str = DEFAULT_DAILY_LOGS_DIR,
):
    """Run indie and AMC restate steps against in-memory history rows."""
    today_date = today_date or date.fromisoformat(today)
    run_date_iso = run_date_iso or today
    for row in history_data:
        enrich_history_row_keys(row, theater_index)
    process_indie_csv_data(
        indie_csv_path,
        history_data,
        announcements_data,
        today,
        theater_index,
        today_date=today_date,
        run_date_iso=run_date_iso,
        logs_dir=logs_dir,
    )
    process_amc_csv_data(
        amc_csv_path,
        history_data,
        announcements_data,
        today,
        theater_index,
        today_date=today_date,
        run_date_iso=run_date_iso,
        logs_dir=logs_dir,
    )
    return history_data


def get_newly_announced_movies(days_back=7, announcements_data=None, reference_date=None):
    """Get movies announced in last N days."""
    if announcements_data is None:
        announcements_file = "public/data/movies_announcements.csv"
        if not os.path.exists(announcements_file):
            return []
        announcements_data = read_csv(announcements_file)

    ref = reference_date
    if ref is None:
        ref = service_date()
    elif isinstance(ref, datetime):
        ref = ref.date()

    cutoff_date = (ref - timedelta(days=days_back)).strftime("%Y-%m-%d")

    new_movies = []
    for row in announcements_data:
        if row['first_announced_date'] >= cutoff_date:
            new_movies.append(row)

    return new_movies

def main():
    run_date = service_date()
    today = run_date.isoformat()
    print(f"Starting daily data processing for {today}")
    
    # Create data directories if they do not exist
    os.makedirs("public/data", exist_ok=True)
    os.makedirs(DEFAULT_DAILY_LOGS_DIR, exist_ok=True)
    HISTORY_PATH.parent.mkdir(parents=True, exist_ok=True)

    # Read existing history and announcements
    history_file = str(HISTORY_PATH)
    announcements_file = "public/data/movies_announcements.csv"
    
    history_data = [normalize_history_row(row) for row in read_csv(history_file)]
    announcements_data = read_csv(announcements_file)

    theater_index = load_theater_index()
    for row in history_data:
        enrich_history_row_keys(row, theater_index)

    # Process indie showtimes (restate today + future per source)
    print("Processing indie showtimes (restate today and future per source)...")
    process_indie_csv_data(
        "public/indieshowtimes.csv", history_data, announcements_data, today, theater_index
    )

    # Process AMC showtimes (restate today + future)
    print("Processing AMC showtimes (restate today and future)...")
    process_amc_csv_data("public/showtimes.csv", history_data, announcements_data, today, theater_index)

    # Save updated data
    print("Saving updated data...")
    save_csv(history_file, history_data, fieldnames=HISTORY_FIELDNAMES)

    print("Emitting showtimes_current.json...")
    from reel_seattle.emit.current import write_showtimes_current
    from reel_seattle.pipeline_report import write_pipeline_report

    current_artifact = write_showtimes_current(history_rows=history_data, reference_date=run_date)

    print("Discovering indie theater collections...")
    try:
        from reel_seattle.collections.pipeline import run_collections_pipeline

        collections_artifact = run_collections_pipeline(sleep_seconds=0.25, stamp_showtimes=True)
        print(
            "  collections_current.json: "
            f"{collections_artifact.get('stats', {}).get('collection_count', 0)} collections / "
            f"{collections_artifact.get('stats', {}).get('membership_count', 0)} memberships"
        )
    except Exception as exc:  # noqa: BLE001 — collection failure must not block daily emit
        print(f"  Collection ingestion failed (showtimes preserved): {exc}")

    print("Discovering NWFF shorts programs...")
    try:
        from reel_seattle.shorts_programs.pipeline import run_shorts_programs_pipeline

        shorts_artifact = run_shorts_programs_pipeline(sleep_seconds=0.25, stamp_showtimes=True)
        print(
            "  shorts_programs_current.json: "
            f"{shorts_artifact.get('stats', {}).get('shorts_program_count', 0)} programs / "
            f"{shorts_artifact.get('stats', {}).get('short_count', 0)} shorts / "
            f"{shorts_artifact.get('stats', {}).get('membership_count', 0)} memberships"
        )
    except Exception as exc:  # noqa: BLE001 — shorts failure must not block daily emit
        print(f"  Shorts program ingestion failed (showtimes preserved): {exc}")

    print("Emitting pipeline_report.json...")
    write_pipeline_report(current_artifact, run_date=today)

    print("Syncing public theater registry...")
    from reel_seattle.registry_sync import sync_public_theaters_registry

    registry_sync = sync_public_theaters_registry()
    if registry_sync.action == "updated":
        print(f"  Updated {registry_sync.public_path}")
    else:
        print(f"  {registry_sync.public_path} already current")

    save_csv(announcements_file, announcements_data)
    
    # Generate newly announced report
    print("Generating newly announced report...")
    from reel_seattle.emit.newly_added import NEWLY_ADDED_DAYS_BACK, write_newly_added_current

    reference_date = datetime.strptime(
        current_artifact["window"]["start_date"], "%Y-%m-%d"
    ).date()
    new_movies = get_newly_announced_movies(
        NEWLY_ADDED_DAYS_BACK,
        announcements_data=announcements_data,
        reference_date=reference_date,
    )
    save_csv("public/data/newly_announced.csv", new_movies)

    print("Emitting newly_added_current.json...")
    newly_added_artifact = write_newly_added_current(
        announcements_data,
        current_artifact,
        reference_date=reference_date,
    )
    print(f"  {len(newly_added_artifact['entries'])} entries in current window")

    print("Emitting leaving_soon_current.json...")
    from reel_seattle.emit.leaving_soon import publish_leaving_soon_current
    from reel_seattle.validate import validate_theaters_registry_file

    registry = validate_theaters_registry_file()
    leaving_soon_result = publish_leaving_soon_current(
        current_artifact,
        registry=registry,
        today=run_date,
    )
    if leaving_soon_result.get("published"):
        artifact = leaving_soon_result["artifact"]
        print(
            f"  {artifact['stats']['flagged_film_count']} model badges "
            f"({artifact['stats'].get('last_chance_count', 0)} last chance / "
            f"{artifact['stats'].get('leaving_soon_count', 0)} leaving soon)"
        )
    else:
        print(
            "  skipped publishing new Leaving Soon predictions "
            f"({leaving_soon_result.get('skipped_reason')})"
        )

    print("Emitting opening_this_week_current.json...")
    from reel_seattle.emit.opening_this_week import write_opening_this_week_current

    opening_artifact = write_opening_this_week_current(
        history_rows=history_data,
        current_artifact=current_artifact,
        reference_date=run_date,
    )
    print(
        f"  {opening_artifact['stats']['entry_count']} openings / "
        f"{opening_artifact['stats']['low_confidence_count']} low-confidence "
        f"(week {opening_artifact['week']['start_date']}.."
        f"{opening_artifact['week']['end_date']})"
    )

    # Rebuild durable screening observation ledger from daily logs.
    # Daily logs remain authoritative raw provenance; this ledger is derived.
    print("Rebuilding screening observation lifecycle ledger...")
    from reel_seattle.history.screening_observation_ledger import (
        rebuild_screening_observation_ledger,
    )

    ledger_result = rebuild_screening_observation_ledger(DEFAULT_DAILY_LOGS_DIR)
    metrics = ledger_result["metrics"]
    print(
        f"  {metrics.get('observation_count', 0)} observations / "
        f"{metrics.get('unique_screening_count', 0)} screenings "
        f"(no_longer_observed={metrics.get('lifecycle_status_counts', {}).get('no_longer_observed', 0)})"
    )

    print(f"Daily processing complete. Processed {len(history_data)} total showtimes, {len(new_movies)} newly announced movies")

if __name__ == "__main__":
    main() 