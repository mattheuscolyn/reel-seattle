"""Thin CLI wrapper for independent-source adapters."""

from __future__ import annotations

from datetime import datetime

import requests

from reel_seattle.service_date import service_date

from reel_seattle.adapters.anderson_school import fetch_anderson_school
from reel_seattle.adapters.beacon import fetch_beacon_showtimes
from reel_seattle.adapters.central_cinema import (
    default_central_cinema_window,
    fetch_central_cinema,
    write_central_cinema_scrape_log,
)
from reel_seattle.adapters.grand_illusion import (
    default_grand_illusion_window,
    fetch_grand_illusion,
    write_grand_illusion_scrape_log,
)
from reel_seattle.adapters.indie_legacy import (
    DEFAULT_INDIE_CSV_PATH,
    DEFAULT_HEADERS,
    build_default_indie_fetch_context,
    raw_showtime_to_legacy_row,
    write_legacy_indie_csv,
)
from reel_seattle.adapters.majestic_bay import fetch_majestic_bay
from reel_seattle.adapters.nwff import (
    default_nwff_window,
    fetch_nwff,
    write_nwff_scrape_log,
)
from reel_seattle.adapters.option_c import write_option_c_scrape_log
from reel_seattle.adapters.scrape_log import (
    DEFAULT_DAILY_LOGS_DIR,
    daily_log_path,
    write_scrape_daily_log,
)
from reel_seattle.adapters.siff import fetch_siff_showtimes
from reel_seattle.adapters.stg import fetch_stg
from reel_seattle.adapters.tasveer import fetch_tasveer
from reel_seattle.adapters.wflm import fetch_wflm
from reel_seattle.source_freshness import PAUSED_SOURCES

CSV_FILENAME = str(DEFAULT_INDIE_CSV_PATH)

_NEW_OPTION_C = (
    ("tasveer", "Tasveer", "fetch_tasveer"),
    ("anderson_school", "Anderson School", "fetch_anderson_school"),
    ("stg", "STG", "fetch_stg"),
    ("majestic_bay", "Majestic Bay", "fetch_majestic_bay"),
    ("wflm", "WFLM", "fetch_wflm"),
)


def collect_indie_showtimes(context):
    """Run indie adapters; return per-source results.

    NWFF, Central, and Grand Illusion failures are isolated: SIFF/Beacon still
    return successfully. Option C sources may be ``None`` when collection raises.
    """
    siff_result = fetch_siff_showtimes(context)
    beacon_result = fetch_beacon_showtimes(context)

    # Indie scrape pagination uses INDIE_SCRAPE_HORIZON_DAYS. Public emit is
    # all-known-future (no upper clip); these bounds only limit HTTP.
    scrape_now = datetime.combine(context.run_date, datetime.min.time())
    nwff_start, nwff_end = default_nwff_window(now=scrape_now)

    nwff_result = None
    try:
        nwff_result = fetch_nwff(nwff_start, nwff_end)
    except Exception as exc:  # noqa: BLE001 - source-local soft-fail
        print(f"ERROR: NWFF collection failed (source-local): {exc}")

    central_start, central_end = default_central_cinema_window(now=scrape_now)

    central_result = None
    try:
        central_result = fetch_central_cinema(central_start, central_end)
    except Exception as exc:  # noqa: BLE001 - source-local soft-fail
        print(f"ERROR: Central Cinema collection failed (source-local): {exc}")

    gi_start, gi_end = default_grand_illusion_window(now=scrape_now)
    grand_illusion_result = None
    try:
        grand_illusion_result = fetch_grand_illusion(gi_start, gi_end)
    except Exception as exc:  # noqa: BLE001 - source-local soft-fail
        print(f"ERROR: Grand Illusion collection failed (source-local): {exc}")

    for message in siff_result.warnings + beacon_result.warnings:
        print(message)
    for message in siff_result.errors + beacon_result.errors:
        print(message)
    if nwff_result is not None:
        for message in nwff_result.warnings:
            print(f"NWFF: {message}")
        for message in nwff_result.errors:
            print(f"NWFF ERROR: {message}")
        print(
            f"NWFF status={nwff_result.contract.get('status')} "
            f"restate_safe={nwff_result.restate_safe} "
            f"records={len(nwff_result.records)}"
        )
    if central_result is not None:
        for message in central_result.warnings:
            print(f"Central Cinema: {message}")
        for message in central_result.errors:
            print(f"Central Cinema ERROR: {message}")
        print(
            f"Central Cinema status={central_result.contract.get('status')} "
            f"restate_safe={central_result.restate_safe} "
            f"records={len(central_result.records)}"
        )
    if grand_illusion_result is not None:
        for message in grand_illusion_result.warnings:
            print(f"Grand Illusion: {message}")
        for message in grand_illusion_result.errors:
            print(f"Grand Illusion ERROR: {message}")
        print(
            f"Grand Illusion status={grand_illusion_result.contract.get('status')} "
            f"restate_safe={grand_illusion_result.restate_safe} "
            f"records={len(grand_illusion_result.records)}"
        )

    added_results = {}
    for source_key, label, fetch_name in _NEW_OPTION_C:
        if source_key in PAUSED_SOURCES:
            print(f"{label}: intentionally paused; skipping collection")
            added_results[source_key] = None
            continue
        result = None
        fetch = globals()[fetch_name]
        try:
            result = fetch(context.window_start, context.window_end)
        except Exception as exc:  # noqa: BLE001 - source-local soft-fail
            print(f"ERROR: {label} collection failed (source-local): {exc}")
        if result is not None:
            for message in result.warnings:
                print(f"{label}: {message}")
            for message in result.errors:
                print(f"{label} ERROR: {message}")
            print(
                f"{label} status={result.contract.get('status')} "
                f"restate_safe={result.restate_safe} "
                f"records={len(result.records)}"
            )
        added_results[source_key] = result

    return (
        siff_result,
        beacon_result,
        nwff_result,
        central_result,
        grand_illusion_result,
        added_results,
    )


def main() -> None:
    run_date = service_date()
    session = requests.Session()
    session.headers.update(DEFAULT_HEADERS)
    context = build_default_indie_fetch_context(run_date=run_date, session=session)

    (
        siff_result,
        beacon_result,
        nwff_result,
        central_result,
        grand_illusion_result,
        added_results,
    ) = collect_indie_showtimes(context)

    siff_json_path = daily_log_path(run_date, "siff")
    beacon_json_path = daily_log_path(run_date, "beacon")
    siff_artifact = write_scrape_daily_log(siff_json_path, "siff", siff_result)
    beacon_artifact = write_scrape_daily_log(beacon_json_path, "beacon", beacon_result)
    print(
        f"Wrote normalized scrape log {siff_json_path}: "
        f"{siff_artifact['stats']['record_count']} records"
    )
    print(
        f"Wrote normalized scrape log {beacon_json_path}: "
        f"{beacon_artifact['stats']['record_count']} records"
    )

    if nwff_result is not None:
        nwff_json_path = daily_log_path(run_date, "nwff", logs_dir=DEFAULT_DAILY_LOGS_DIR)
        write_nwff_scrape_log(nwff_json_path, nwff_result.log_envelope)
        print(
            f"Wrote NWFF Option C scrape log {nwff_json_path}: "
            f"{len(nwff_result.records)} records "
            f"(restate_safe={nwff_result.restate_safe})"
        )

    if central_result is not None:
        central_json_path = daily_log_path(
            run_date, "central_cinema", logs_dir=DEFAULT_DAILY_LOGS_DIR
        )
        write_central_cinema_scrape_log(central_json_path, central_result.log_envelope)
        print(
            f"Wrote Central Cinema Option C scrape log {central_json_path}: "
            f"{len(central_result.records)} records "
            f"(restate_safe={central_result.restate_safe})"
        )

    if grand_illusion_result is not None:
        gi_json_path = daily_log_path(
            run_date, "grand_illusion", logs_dir=DEFAULT_DAILY_LOGS_DIR
        )
        write_grand_illusion_scrape_log(gi_json_path, grand_illusion_result.log_envelope)
        print(
            f"Wrote Grand Illusion Option C scrape log {gi_json_path}: "
            f"{len(grand_illusion_result.records)} records "
            f"(restate_safe={grand_illusion_result.restate_safe})"
        )

    for source_key, result in added_results.items():
        if result is None:
            continue
        json_path = daily_log_path(run_date, source_key, logs_dir=DEFAULT_DAILY_LOGS_DIR)
        write_option_c_scrape_log(json_path, result.log_envelope)
        print(
            f"Wrote {source_key} Option C scrape log {json_path}: "
            f"{len(result.records)} records "
            f"(restate_safe={result.restate_safe})"
        )

    records = list(siff_result.records) + list(beacon_result.records)
    if nwff_result is not None:
        records.extend(nwff_result.records)
    if central_result is not None:
        records.extend(central_result.records)
    if grand_illusion_result is not None:
        records.extend(grand_illusion_result.records)
    for result in added_results.values():
        if result is not None:
            records.extend(result.records)
    rows = [raw_showtime_to_legacy_row(record) for record in records]
    write_legacy_indie_csv(CSV_FILENAME, rows)
    print(f"Saved {len(rows)} showtimes to {CSV_FILENAME}.")


if __name__ == "__main__":
    main()
