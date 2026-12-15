"""Daily refreshes must share one Seattle date, independent of runner time."""

import json
import os
import subprocess
import sys
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

import run_daily_scraping
from reel_seattle.service_date import SERVICE_DATE_ENV, service_date

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    ("utc", "expected"),
    [
        ("2026-12-14T23:59:47+00:00", "2026-12-14"),  # Incident start.
        ("2026-12-15T00:29:02+00:00", "2026-12-14"),  # Same run, UTC rolled.
        ("2026-12-15T06:00:00+00:00", "2026-12-14"),  # Scheduled, 10 p.m. PST.
        ("2026-12-15T08:00:00+00:00", "2026-12-15"),  # Seattle midnight.
        ("2026-07-15T06:00:00+00:00", "2026-07-14"),  # Scheduled, 11 p.m. PDT.
        ("2026-07-15T07:00:00+00:00", "2026-07-15"),  # Seattle midnight in summer.
    ],
)
def test_seattle_service_clock(monkeypatch, utc, expected):
    monkeypatch.delenv(SERVICE_DATE_ENV, raising=False)
    assert service_date(now=datetime.fromisoformat(utc)) == date.fromisoformat(expected)


@pytest.mark.parametrize("pinned", [None, "2026-12-13"])
def test_orchestrator_pins_date_in_every_child(monkeypatch, pinned):
    start = datetime.fromisoformat("2026-12-14T23:59:47+00:00")
    after_both_midnights = datetime.fromisoformat("2026-12-15T08:01:00+00:00")
    clock = iter([start, after_both_midnights])
    monkeypatch.setattr(run_daily_scraping, "datetime", SimpleNamespace(now=lambda tz: next(clock)))
    monkeypatch.delenv(SERVICE_DATE_ENV, raising=False)
    if pinned is not None:
        monkeypatch.setenv(SERVICE_DATE_ENV, pinned)
    calls = []

    def fake_child(argv, *, env, **kwargs):
        child_clock = start if not calls else after_both_midnights
        with monkeypatch.context() as child:
            child.setenv(SERVICE_DATE_ENV, env[SERVICE_DATE_ENV])
            calls.append((argv[-1], service_date(now=child_clock).isoformat()))
        return SimpleNamespace(stdout="")

    monkeypatch.setattr(run_daily_scraping.subprocess, "run", fake_child)
    assert run_daily_scraping.main()
    assert calls == [
        (name, pinned or "2026-12-14")
        for name in ("webscrapetheaters.py", "amc_logger.py", "daily_processor.py")
    ]


def test_freshness_script_uses_workflow_date_and_still_rejects_future(tmp_path):
    report = tmp_path / "report.json"
    args = [sys.executable, "scripts/check_source_freshness.py", "--report", str(report)]
    env = {**os.environ, SERVICE_DATE_ENV: "2026-12-14"}
    for stamp, result, message in [
        ("2026-12-14", 0, "successfully ingested today"),
        ("2026-12-13", 0, "not successfully refreshed today"),
        ("2026-12-12", 1, "2 days ago"),
        ("2026-12-15", 1, "future successful-run date"),
    ]:
        report.write_text(json.dumps({"sources": {"central_cinema": {"last_successful_run": stamp}}}))
        reply = subprocess.run(args, cwd=ROOT, env=env, text=True, capture_output=True)
        assert reply.returncode == result
        assert message in reply.stdout
