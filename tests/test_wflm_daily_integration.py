from datetime import date
from pathlib import Path

from daily_processor import add_new_showtime, process_indie_csv_data
from reel_seattle.adapters.option_c import write_option_c_scrape_log
from reel_seattle.adapters.scrape_log import daily_log_path
from reel_seattle.adapters.wflm import fetch_wflm
from reel_seattle.emit.current import build_showtimes_current
from reel_seattle.normalize.theaters import build_theater_index
from reel_seattle.pipeline_report import build_pipeline_report
from reel_seattle.prototypes.grand_illusion import resolve_screening_venue
from reel_seattle.validate import validate_pipeline_report, validate_theaters_registry_file

TODAY = date(2026, 12, 14)
END = date(2027, 2, 28)


def card(caption, href=None):
    link = f'<a href="{href}"><img></a>' if href else ""
    return f'<figure>{link}<figcaption class="gallery-caption-content">{caption}</figcaption></figure>'


def sample(*cards, status=200):
    markup = "<title>The Egyptian</title>" + "".join(cards)
    return fetch_wflm(TODAY, END, fetch=lambda *_a, **_k: (status, markup.encode(), {}))


def ticket(slug):
    return "https://app.promotix.com/events/details/" + slug + "-tickets"


def test_gallery_and_cross_year_and_midnight():
    home_alone = card("FRI // 12.18 // 7:00 PM", ticket("HOME-ALONE"))
    result = sample(home_alone, home_alone,
                    card("SAT // 12.19 // MIDNIGHT", ticket("MIDNIGHT-MOVIE---Deadly-Games")),
                    card("Friday // 1.1.27 // 4:20 PM",
                         "https://www.strangertickets.com/events/189956050/2001-a-space-odyssey"))
    assert result.restate_safe
    assert [(r.title_raw, r.date_raw, r.time_raw) for r in result.records] == [
        ("Home Alone", "12/18/2026", "7:00 PM"),
        ("Deadly Games", "12/20/2026", "12:00 AM"),
        ("2001: A Space Odyssey", "01/01/2027", "4:20 PM"),
    ]


def test_block_and_unknown_markup_cannot_clear_future_rows():
    assert not sample(status=403).restate_safe
    assert not sample().restate_safe


def test_partial_preserves_old_rows_and_partner_is_published_once(tmp_path: Path):
    result = sample(
        card("FRI // 12.18 // 7:00 PM", ticket("HOME-ALONE")),
        card("SAT // 2.19 // 7:00 pm", ticket("MISMATCH")),
        card("SUN // 12.20 // Grand Illusion ticketed event",
             "https://grandillusioncinema.org/film/love-exposure-new-4k-restoration/"),
    )
    assert result.contract["status"] == "partial_failure"
    assert len(result.records) == 1
    registry = validate_theaters_registry_file()
    index = build_theater_index(registry)
    assert resolve_screening_venue("The Egyptian Theater – 805 E Pine St, Seattle", index) == (
        "the-egyptian", "The Egyptian Theater", False, None)
    write_option_c_scrape_log(daily_log_path(TODAY, "wflm", logs_dir=tmp_path), result.log_envelope)
    history = []
    for source, title, day, time in [
        ("grand_illusion", "Love Exposure", "12/20/2026", "1:00 PM"),
        ("wflm", "Prior Screening", "12/21/2026", "8:00 PM"),
    ]:
        row = dict(Theater="The Egyptian Theater", Film=title, Date=day, Time=time)
        if source == "grand_illusion":
            row.update(source_film_id="love-exposure-new-4k-restoration",
                       source_showtime_id="love-exposure|the-egyptian|2026-12-20|13:00",
                       source_film_url="https://grandillusioncinema.org/film/love-exposure-new-4k-restoration/")
        add_new_showtime(row, history, "12/13/2026", source, index)
    for _ in range(2):
        process_indie_csv_data(tmp_path / "none", history, [], "12/14/2026", index,
                               today_date=TODAY, run_date_iso=TODAY.isoformat(), logs_dir=tmp_path)
    assert len(history) == 3
    live = build_showtimes_current(
        history, registry=registry, reference_date=TODAY,
        performance_identity_path=tmp_path / "identities.json", persist_performance_identity=True)
    assert {x["film_title"]: (x["theater_id"], x["source"]) for x in live["showtimes"]} == {
        "Love Exposure": ("the-egyptian", "grand_illusion"),
        "Home Alone": ("the-egyptian", "wflm"),
        "Prior Screening": ("the-egyptian", "wflm"),
    }
    assert len(live["showtimes"]) == 3
    validate_pipeline_report(build_pipeline_report(live))


def test_classified_cinema_without_ticket_and_distributor_corrected_time():
    result = sample(
        card("TUES // 12.15 // 7:30 PM", "https://www.instagram.com/classifiedcinema"),
        card("SAT // 2.19 // 7:00 pm", ticket("TO-ALL-THE-BOOKS")),
    )
    assert result.restate_safe
    assert [(r.title_raw, r.date_raw, r.time_raw, r.ticket_url_raw) for r in result.records] == [
        ("Classified Cinema: Secret Movie", "12/15/2026", "7:30 PM", None),
        ("To All the Books", "12/19/2026", "7:30 PM", ticket("TO-ALL-THE-BOOKS")),
    ]


def test_named_months_explicit_midnight_and_multiple_showtimes():
    result = sample(
        card("FRIDAY // JAN 1 // 4:20 PM", "https://www.strangertickets.com/events/189956050/2001-a-space-odyssey"),
        card("SATURDAY // JAN 2 // MIDNIGHT", "https://www.strangertickets.com/events/190101233/uhf"),
        card("SUNDAY // JAN 31 // 1:30 PM, 3:30 PM, 7:00 PM", "https://www.strangertickets.com/events/190142895/the-man-with-no-name-trilogy"),
    )
    # January-only gallery on Dec 14: accept the rows, keep prior December ones.
    assert not result.restate_safe
    assert [(r.date_raw, r.time_raw) for r in result.records] == [
        ("01/01/2027", "4:20 PM"), ("01/03/2027", "12:00 AM"),
        ("01/31/2027", "1:30 PM"), ("01/31/2027", "3:30 PM"), ("01/31/2027", "7:00 PM"),
    ]


def test_named_month_date_disagreement_and_unconfirmed_slot_fail_closed():
    result = sample(
        card("MONDAY // JAN 1 // 4:20 PM", ticket("MISMATCH")),
        card("SUNDAY // JAN 31 // 1:30 PM, TBD", ticket("AMBIGUOUS")),
        card("SUNDAY // JANUFOO 31 // 1:30 PM", ticket("BAD-MONTH")),
    )
    assert not result.restate_safe
    assert result.records == []


def test_series_pass_and_explicit_final_special_screening_and_alternate_ticket_host():
    from reel_seattle.film_identity.eligibility import classify_eligibility, NON_FILM
    result = sample(
        card("SATURDAYS THROUGHOUT JANUARY // 4:00PM", "https://www.strangertickets.com/events/190098892/nirvanna-the-band-the-show-seasons-1-2-and-nirvanna-the-band-the-show-the-movie-commentary-track"),
        card("SATURDAY // JAN 30 // 4:00PM", "https://www.strangertickets.com/events/190100183/nirvanna-the-band-the-show-the-movie-commentary-track"),
        card("THURSDAY // JAN 7 // 7:00 PM // SFCS Awards and Screening of WILDWOOD", "https://www.strangertickets.com/events/189972323/seattle-film-critics-society-awards"),
        card("SATURDAY // JAN 23 // MIDNIGHT", "https://thestranger.boldtypetickets.com/events/190128584/hot-rod"),
    )
    assert not result.restate_safe
    assert len(result.records) == 7
    series = [r for r in result.records if r.title_raw == "Nirvanna the Band the Show (Seasons 1 & 2)"]
    assert [r.date_raw for r in series] == ["01/02/2027", "01/09/2027", "01/16/2027", "01/23/2027"]
    assert classify_eligibility(source_title=series[0].title_raw, source="wflm").status == NON_FILM
    final = [r for r in result.records if r.date_raw == "01/30/2027"]
    assert len(final) == 1 and "Commentary Track" in final[0].title_raw
    wildwood = next(r for r in result.records if r.title_raw.startswith("Wildwood"))
    assert wildwood.attributes["identity_title"] == "Wildwood" and wildwood.time_raw == "7:00 PM"
    hotrod = next(r for r in result.records if r.title_raw == "Hot Rod")
    assert hotrod.date_raw == "01/24/2027" and hotrod.time_raw == "12:00 AM"
    assert hotrod.ticket_url_raw.startswith("https://thestranger.boldtypetickets.com/")
    assert not any("unresolved_wflm_listing" in w for w in result.warnings)
