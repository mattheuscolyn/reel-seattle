"""Inventory unique source film identities from public showtimes (+ AMC catalog)."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Mapping

from reel_seattle.film_identity.constants import (
    ENTITY_BROADCAST_EVENT,
    ENTITY_COMPOSITE_EVENT,
    ENTITY_DOUBLE_FEATURE,
    ENTITY_FEATURE_FILM,
    ENTITY_FESTIVAL_PROGRAM,
    ENTITY_LIVE_EVENT,
    ENTITY_MULTI_FEATURE_PROGRAM,
    ENTITY_MYSTERY_SCREENING,
    ENTITY_SHORT_FILM,
    ENTITY_SHORTS_PROGRAM,
)
from reel_seattle.film_identity.eligibility import classify_eligibility, normalize_search_title
from reel_seattle.film_identity.ids import fallback_film_id
from reel_seattle.film_identity.normalize_text import parse_person_names
from reel_seattle.film_identity.presentation import interpret_source_years
from reel_seattle.normalize import extract_year_hint
from reel_seattle.validate import PROJECT_ROOT

DEFAULT_SHOWTIMES_REL = "public/data/showtimes_current.json"
DEFAULT_PRODUCTS_REL = "data/source_catalog/amc_movie_products.json"


@dataclass
class SourceIdentityRecord:
    source: str
    source_film_id: str | None
    showtime_film_key: str | None
    source_title: str | None
    identity_title: str | None
    normalized_title: str | None
    program_series: str | None
    year_hint: int | None
    runtime_min: int | None
    directors_raw: str | None
    release_year: int | None
    screening_variant_type: str | None
    is_special_screening: bool | None
    eligibility: str
    eligibility_reasons: list[str] = field(default_factory=list)
    film_id_fallback: str | None = None
    occurrence_count: int = 0
    first_start: str | None = None
    last_start: str | None = None
    entity_kind: str | None = None
    program_kind: str | None = None
    year_interpretation: dict | None = None
    presentation_labels: list[str] = field(default_factory=list)
    directors_normalized: list[str] = field(default_factory=list)
    identity_title_candidate: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def load_json(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise ValueError(f"expected object JSON: {path}")
    return data


def _listing_group_key(source: str, source_film_id: str | None, film_key: str | None) -> str:
    return f"{source}|id|{source_film_id}" if source_film_id else f"{source}|key|{film_key}"


def inventory_source_identities(
    *,
    showtimes_path: Path | None = None,
    products_path: Path | None = None,
    root: Path | None = None,
) -> dict[str, Any]:
    base = root or PROJECT_ROOT
    showtimes_path = showtimes_path or (base / DEFAULT_SHOWTIMES_REL)
    products_path = products_path or (base / DEFAULT_PRODUCTS_REL)

    showtimes_doc = load_json(showtimes_path)
    films = {
        f.get("showtime_film_key"): f
        for f in (showtimes_doc.get("films") or [])
        if isinstance(f, Mapping) and f.get("showtime_film_key")
    }
    products_by_id: dict[str, Mapping[str, Any]] = {}
    if products_path.exists():
        products_doc = load_json(products_path)
        for product in products_doc.get("products") or []:
            if not isinstance(product, Mapping):
                continue
            sid = product.get("source_film_id")
            if sid not in (None, ""):
                products_by_id[str(sid)] = product

    collection_titles = _collection_identity_titles(base)

    rows = showtimes_doc.get("showtimes") or []
    screening_years_by_group: dict[str, set[int]] = {}
    for row in rows:
        if not isinstance(row, Mapping):
            continue
        try:
            year = date.fromisoformat(row.get("date")).year
        except (TypeError, ValueError):
            continue
        key = _listing_group_key(
            str(row.get("source") or "").strip(),
            _opt_str(row.get("source_film_id")),
            _opt_str(row.get("showtime_film_key")),
        )
        screening_years_by_group.setdefault(key, set()).add(year)

    grouped: dict[str, SourceIdentityRecord] = {}
    for row in rows:
        if not isinstance(row, Mapping):
            continue
        source = str(row.get("source") or "").strip()
        if not source:
            continue
        source_film_id = _opt_str(row.get("source_film_id"))
        showtime_film_key = _opt_str(row.get("showtime_film_key"))
        source_title = _opt_str(row.get("source_title")) or _opt_str(row.get("film_title"))
        identity_title = _opt_str(row.get("identity_title"))
        source_release_year = _opt_int(row.get("release_year"))
        source_program_series = _opt_str(row.get("program_series"))
        group_key = _listing_group_key(source, source_film_id, showtime_film_key)
        film = films.get(showtime_film_key) or {}
        product = products_by_id.get(source_film_id or "") if source == "amc" else None

        if group_key not in grouped:
            runtime = _opt_int(film.get("runtime_min"))
            directors = None
            product_year = None
            if product:
                runtime = runtime or _opt_int(product.get("runtime_min"))
                directors = _opt_str(product.get("directors_raw"))
                product_year = _year_from_date(product.get("release_date_utc"))
            year_info = interpret_source_years(
                source_title=source_title,
                product_year=product_year,
                explicit_canonical_year=source_release_year,
                screening_years=tuple(sorted(screening_years_by_group.get(group_key, ()))),
                source=source,
            )
            release_year = year_info.scoring_year()
            program_series = source_program_series or year_info.program_series
            year_hint = release_year or extract_year_hint(source_title)
            eligibility = classify_eligibility(
                source_title=source_title,
                screening_variant_type=_opt_str(
                    row.get("screening_variant_type") or film.get("screening_variant_type")
                ),
                is_special_screening=bool(
                    row.get("is_special_screening")
                    if row.get("is_special_screening") is not None
                    else film.get("is_special_screening")
                ),
                source=source,
            )
            try:
                fallback = fallback_film_id(
                    source=source,
                    source_film_id=source_film_id,
                    showtime_film_key=showtime_film_key,
                )
            except ValueError:
                fallback = None
            grouped[group_key] = SourceIdentityRecord(
                source=source,
                source_film_id=source_film_id,
                showtime_film_key=showtime_film_key,
                source_title=source_title,
                identity_title=identity_title,
                normalized_title=normalize_search_title(identity_title, source=source)
                or eligibility.search_title
                or year_info.base_title
                or normalize_search_title(source_title, source=source),
                program_series=program_series,
                year_hint=year_hint,
                runtime_min=runtime,
                directors_raw=directors,
                release_year=release_year,
                screening_variant_type=_opt_str(
                    row.get("screening_variant_type") or film.get("screening_variant_type")
                ),
                is_special_screening=bool(film.get("is_special_screening"))
                if film
                else None,
                eligibility=eligibility.status,
                eligibility_reasons=list(eligibility.reasons),
                film_id_fallback=fallback,
                occurrence_count=0,
                entity_kind=eligibility.entity_kind,
                program_kind=_program_kind_from_entity(eligibility.entity_kind),
                year_interpretation=year_info.to_dict(),
                presentation_labels=list(year_info.presentation_labels),
                directors_normalized=parse_person_names(directors),
                identity_title_candidate=collection_titles.get(group_key),
            )

        record = grouped[group_key]
        record.occurrence_count += 1
        start = _opt_str(row.get("start_datetime") or row.get("starts_at"))
        if start:
            if record.first_start is None or start < record.first_start:
                record.first_start = start
            if record.last_start is None or start > record.last_start:
                record.last_start = start

    identities = sorted(
        grouped.values(),
        key=lambda r: (r.source, r.source_film_id or "", r.showtime_film_key or ""),
    )
    by_source: dict[str, dict[str, int]] = {}
    program_kind_counts: dict[str, int] = {}
    for record in identities:
        bucket = by_source.setdefault(
            record.source,
            {
                "total": 0,
                "with_source_film_id": 0,
                "eligible": 0,
                "non_film": 0,
                "ambiguous_program": 0,
                "with_runtime": 0,
                "with_year": 0,
                "with_directors": 0,
            },
        )
        bucket["total"] += 1
        if record.source_film_id:
            bucket["with_source_film_id"] += 1
        bucket[record.eligibility] = bucket.get(record.eligibility, 0) + 1
        if record.runtime_min is not None:
            bucket["with_runtime"] += 1
        if record.year_hint is not None:
            bucket["with_year"] += 1
        if record.directors_raw:
            bucket["with_directors"] += 1
        if record.program_kind:
            program_kind_counts[record.program_kind] = (
                program_kind_counts.get(record.program_kind, 0) + 1
            )

    return {
        "schema_version": "1.0.0",
        "showtimes_path": str(showtimes_path.as_posix()),
        "products_path": str(products_path.as_posix()) if products_path.exists() else None,
        "total_unique_source_identities": len(identities),
        "by_source": by_source,
        "program_kind_counts": dict(sorted(program_kind_counts.items())),
        "identities": [r.to_dict() for r in identities],
    }




def _program_kind_from_entity(entity_kind: str | None) -> str:
    """Collapse matcher entity kinds into the audit-facing source program taxonomy."""
    if entity_kind == ENTITY_FEATURE_FILM:
        return "feature_film"
    if entity_kind == ENTITY_SHORT_FILM:
        return "short_film"
    if entity_kind == ENTITY_SHORTS_PROGRAM:
        return "shorts_program"
    if entity_kind in {
        ENTITY_DOUBLE_FEATURE,
        ENTITY_MULTI_FEATURE_PROGRAM,
        ENTITY_COMPOSITE_EVENT,
    }:
        return "multi_feature_program"
    if entity_kind == ENTITY_FESTIVAL_PROGRAM:
        return "festival_program"
    if entity_kind == ENTITY_MYSTERY_SCREENING:
        return "mystery_screening"
    if entity_kind == ENTITY_BROADCAST_EVENT:
        return "broadcast_event"
    if entity_kind == ENTITY_LIVE_EVENT:
        return "live_event"
    return "unknown_program"

def _opt_str(value: Any) -> str | None:
    if value in (None, ""):
        return None
    text = str(value).strip()
    return text or None


def _opt_int(value: Any) -> int | None:
    if value in (None, ""):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _collection_identity_titles(root: Path) -> dict[str, str]:
    """Map listing keys to evidence-based identity title candidates."""
    from reel_seattle.collections.artifact import load_artifact
    from reel_seattle.collections.join import listing_key

    doc = load_artifact(root / "public/data/collections_current.json")
    if not doc:
        return {}
    out: dict[str, str] = {}
    for row in doc.get("memberships") or []:
        if not isinstance(row, Mapping):
            continue
        candidate = str(row.get("identityTitleCandidate") or "").strip()
        if not candidate:
            continue
        key = listing_key(
            str(row.get("source") or ""),
            str(row.get("sourceFilmId") or "").strip() or None,
            None,
        )
        if key:
            out[key] = candidate
    return out


def _year_from_date(value: Any) -> int | None:
    text = _opt_str(value)
    if not text or len(text) < 4 or not text[:4].isdigit():
        return None
    return int(text[:4])
