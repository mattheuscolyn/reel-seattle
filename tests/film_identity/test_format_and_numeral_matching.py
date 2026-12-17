import json

import pytest

from reel_seattle.film_identity.inventory import inventory_source_identities
from reel_seattle.film_identity.matcher import match_source_identity
from reel_seattle.film_identity.presentation import interpret_source_years


class RecordingClient:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    def search_movie(self, title, year=None):
        self.calls.append((title, year))
        return {"results": self.responses.get((title, year), [])}

    def movie_details(self, tmdb_id):
        return next(row for rows in self.responses.values() for row in rows if row["id"] == tmdb_id)


@pytest.mark.parametrize(("title", "expected"), [
    ("2001: A Space Odyssey", None),
    ("November 1963", None),
    ("2001: A Space Odyssey (1968)", 1968),
    ("Batman (1989)", 1989),
    ("Avengers: Doomsday (2026, US, English)", 2026),
])
def test_release_annotation_not_movie_title_numeral(title, expected):
    assert interpret_source_years(source_title=title).search_year() == expected


def test_title_numeral_does_not_return_as_inventory_year_hint(tmp_path):
    p = tmp_path / "showtimes.json"
    p.write_text(json.dumps({"showtimes": [{
        "source": "wflm", "source_film_id": "2001", "showtime_film_key": "2001-a-space-odyssey-2001",
        "source_title": "2001: A Space Odyssey", "identity_title": "2001: A Space Odyssey",
        "date": "2027-01-01",
    }], "films": []}))
    identity = inventory_source_identities(showtimes_path=p, products_path=tmp_path / "none.json", root=tmp_path)["identities"][0]
    assert identity["year_hint"] is None
    title = "2001: A Space Odyssey"
    client = RecordingClient({(title, None): [{
        "id": 62, "title": title, "release_date": "1968-04-02", "runtime": 149,
    }]})
    result = match_source_identity(identity, client=client, decisions_doc={"decisions": []})
    assert client.calls == [(title, None)]
    assert result["candidates"][0]["tmdb_id"] == 62
    assert not result["candidates"][0]["signals"]["year_conflict"]
    assert result["auto_confirm_blocked_reason"] == "weak_title_only_match"


@pytest.mark.parametrize(("title", "base", "year", "tmdb_id", "runtime"), [
    ("It's a Wonderful Life in 35mm", "It's a Wonderful Life", 1946, 1585, 130),
    ("Muscle (2K Restoration)", "Muscle", 1989, 49593, 58),
])
def test_format_retry_matches_using_source_year_and_runtime(title, base, year, tmdb_id, runtime):
    identity = {
        "source": "grand_illusion", "source_film_id": str(tmdb_id), "source_title": title,
        "showtime_film_key": "fixture", "release_year": year, "runtime_min": runtime,
        "eligibility": "eligible",
    }
    candidate = {"id": tmdb_id, "title": base, "release_date": f"{year}-01-01", "runtime": runtime}
    client = RecordingClient({(base, year): [candidate]})
    result = match_source_identity(identity, client=client, decisions_doc={"decisions": []})
    assert result["tmdb_id"] == tmdb_id
    assert result["source_identities"][0]["source_title"] == title
    assert [q["reason"] for q in result["provenance"]["tmdb_search_queries"]][-1] == "format_suffix_retry"
    original_query = result["provenance"]["tmdb_search_queries"][0]["title"]
    assert original_query != base
    # If original lookup succeeds, do not let the retry change it.
    client = RecordingClient({(original_query, year): [{**candidate, "title": original_query}]})
    result = match_source_identity(identity, client=client, decisions_doc={"decisions": []})
    assert (base, year) not in client.calls
    assert result["tmdb_id"] == tmdb_id
