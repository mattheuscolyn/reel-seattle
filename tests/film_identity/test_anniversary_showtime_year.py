import json

import pytest

from reel_seattle.film_identity.inventory import inventory_source_identities
from reel_seattle.film_identity.matcher import match_source_identity
from reel_seattle.film_identity.presentation import interpret_source_years


TITLE = "The Holiday - 20th Anniversary"


@pytest.mark.parametrize(("product_year", "show_years", "expected", "derived"), [
    (2026, (2026,), 2006, True),
    (2026, (2027,), 2006, True),
    (2006, (2026,), 2006, False),
    (2026, (), None, False),
    (2026, (2024,), None, False),
])
def test_subtract_only_from_a_year_close_to_a_real_showtime(product_year, show_years, expected, derived):
    result = interpret_source_years(
        source_title=TITLE, product_year=product_year, screening_years=show_years,
    )
    assert result.scoring_year() == expected
    assert result.search_year() == expected
    assert result.anniversary_year_derived is derived


def test_explicit_original_year_survives_anniversary_and_nearby_product_year():
    result = interpret_source_years(
        source_title=TITLE, product_year=2026, explicit_canonical_year=2006,
        screening_years=(2026,),
    )
    assert result.scoring_year() == 2006
    assert result.anniversary_year_derived is False


@pytest.mark.parametrize("product_year", [2006, 2026])
def test_holiday_inventory_does_not_subtract_twice_and_queries_correct_year(tmp_path, product_year):
    showtimes = tmp_path / "showtimes.json"
    showtimes.write_text(json.dumps({"showtimes": [
        {"source":"amc", "source_film_id":"85358", "source_title":TITLE,
         "showtime_film_key":"holiday-20th-anniversary", "date":"2027-01-01"},
        {"source":"amc", "source_film_id":"85358", "source_title":TITLE,
         "showtime_film_key":"holiday-20th-anniversary", "date":"2026-12-16"},
    ]}))
    products = tmp_path / "products.json"
    products.write_text(json.dumps({"products": [
        {"source_film_id":"85358", "release_date_utc":f"{product_year}-12-11T06:00:00Z", "runtime_min":135},
    ]}))
    inventory = inventory_source_identities(showtimes_path=showtimes, products_path=products, root=tmp_path)
    identity = inventory["identities"][0]
    assert identity["year_interpretation"]["screening_years"] == [2026, 2027]
    assert identity["release_year"] == 2006

    class TestClient:
        calls = []

        def search_movie(self, title, year=None):
            self.calls.append((title, year))
            if title == "The Holiday" and year in (2006, None):
                return {"results":[{"id":1581, "title":"The Holiday", "release_date":"2006-12-08"}]}
            return {"results":[]}

        def movie_details(self, tmdb_id):
            assert tmdb_id == 1581
            return {"id":1581, "title":"The Holiday", "release_date":"2006-12-08", "runtime":132}

    client = TestClient()
    result = match_source_identity(identity, client=client, decisions_doc={"decisions":[]})
    assert ("The Holiday", 2006) in client.calls
    assert all(year != 1986 for _, year in client.calls)
    assert result["tmdb_id"] == 1581
    assert result["match_status"] == "confirmed_automatic"
