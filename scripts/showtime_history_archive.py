#!/usr/bin/env python3
"""Store the exact historical CSV in bounded gzip blobs; hydrate before use."""

import argparse
import gzip
import hashlib
import json
import os
import tempfile
from pathlib import Path

CHUNK_BYTES = 16 * 1024 * 1024
MANIFEST = "manifest.json"


def pack(csv_path, archive, chunk_bytes=CHUNK_BYTES):
    if not 0 < chunk_bytes <= CHUNK_BYTES:
        raise ValueError("Invalid showtime history chunk size")
    archive.mkdir(parents=True, exist_ok=True)
    parts = []
    digest = hashlib.sha256()
    total = 0
    with csv_path.open("rb") as src:
        while raw := src.read(chunk_bytes):
            digest.update(raw)
            total += len(raw)
            name = f"part-{len(parts):06d}.csv.gz"
            (archive / name).write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))
            parts.append(name)
    if not parts:
        raise ValueError("Refusing to publish empty showtime history")
    for stale in set(archive.glob("part-*.csv.gz")) - {archive / p for p in parts}:
        stale.unlink()
    (archive / MANIFEST).write_text(
        json.dumps({"version": 1, "bytes": total, "sha256": digest.hexdigest(), "parts": parts},
                   indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Archived {total:,} bytes across {len(parts)} gzip parts; SHA-256 {digest.hexdigest()}")


def hydrate(csv_path, archive):
    if not archive.exists():
        if not csv_path.is_file() or not csv_path.stat().st_size:
            raise FileNotFoundError(f"No showtime history at {archive} or {csv_path}")
        print("Using existing tracked CSV as migration baseline")
        return
    manifest = json.loads((archive / MANIFEST).read_text(encoding="utf-8"))
    parts = manifest["parts"]
    if (manifest["version"] != 1 or not parts or
            parts != [f"part-{i:06d}.csv.gz" for i in range(len(parts))]):
        raise ValueError("Invalid showtime history manifest")
    tmp_path = None
    digest = hashlib.sha256()
    total = 0
    try:
        with tempfile.NamedTemporaryFile(dir=csv_path.parent, delete=False) as dest:
            tmp_path = Path(dest.name)
            for name in parts:
                with gzip.open(archive / name, "rb") as src:
                    raw = src.read(CHUNK_BYTES + 1)
                    if not 0 < len(raw) <= CHUNK_BYTES:
                        raise ValueError(f"Invalid uncompressed size: {name}")
                digest.update(raw)
                total += len(raw)
                dest.write(raw)
        if digest.hexdigest() != manifest["sha256"] or total != manifest["bytes"]:
            raise ValueError("Showtime history checksum or size mismatch")
        os.replace(tmp_path, csv_path)
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
    print(f"Restored {total:,} bytes of showtime history; SHA-256 {digest.hexdigest()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["pack", "hydrate"])
    parser.add_argument("--csv", type=Path, default=Path("data/history/showtimes_history.csv"))
    parser.add_argument("--archive", type=Path, default=Path("data/history/showtimes_history_parts"))
    args = parser.parse_args()
    {"pack": pack, "hydrate": hydrate}[args.action](args.csv, args.archive)
