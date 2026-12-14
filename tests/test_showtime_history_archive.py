import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "showtime_history_archive",
    Path(__file__).resolve().parents[1] / "scripts/showtime_history_archive.py",
)
archive_code = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive_code)


def test_migration_and_exact_roundtrip(tmp_path):
    working = tmp_path / "history.csv"
    archive = tmp_path / "parts"
    content = 'title,date\r\n"Mañana\nsoir",2026-01-01\r\n'.encode()
    working.write_bytes(content)
    archive_code.hydrate(working, archive)
    assert working.read_bytes() == content
    archive_code.pack(working, archive, chunk_bytes=5)
    snapshot = {p.name: p.read_bytes() for p in archive.iterdir()}
    archive_code.pack(working, archive, chunk_bytes=5)
    assert snapshot == {p.name: p.read_bytes() for p in archive.iterdir()}
    working.unlink()
    archive_code.hydrate(working, archive)
    assert working.read_bytes() == content


def test_corrupt_archive_never_replaces_seed(tmp_path):
    working = tmp_path / "history.csv"
    archive = tmp_path / "parts"
    working.write_bytes(b"baseline")
    archive_code.pack(working, archive)
    (archive / "part-000000.csv.gz").unlink()
    with pytest.raises(FileNotFoundError):
        archive_code.hydrate(working, archive)
    assert working.read_bytes() == b"baseline"


def test_missing_history_fails_closed(tmp_path):
    with pytest.raises(FileNotFoundError):
        archive_code.hydrate(tmp_path / "history.csv", tmp_path / "parts")
