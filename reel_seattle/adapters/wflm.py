"""Read public WFLM gallery captions and their outbound ticket links."""

from __future__ import annotations

import re
from datetime import date, timedelta
from urllib.parse import unquote, urlsplit

from bs4 import BeautifulSoup

from reel_seattle.adapters.option_c import Screen, assemble_option_c, load_registry_theater_ids
from reel_seattle.adapters.source_http import SourceHttpError, http_exchange

SOURCE = "wflm"
THEATER_ID = "the-egyptian"
THEATER_NAME = "The Egyptian Theater"
SCHEDULE_URL = "https://www.wflmseattle.com/coming-soon"
DAY = re.compile(r"(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?")
MONTHS = {name: i for i, month in enumerate((
    "january", "february", "march", "april", "may", "june", "july", "august",
    "september", "october", "november", "december"
), 1) for name in (month, month[:3])}
MONTH_DAY = re.compile(r"([A-Za-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?", re.I)
TIME = re.compile(r"^(\d{1,2}):(\d{2})\s*([ap])\.?m\.?(?!\w)", re.I)
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
PARTNER_HOSTS = {"grandillusioncinema.org", "www.grandillusioncinema.org"}
CLASSIFIED_CINEMA_LINK = "https://www.instagram.com/classifiedcinema"
# Venue gallery explicitly lists Saturdays throughout January; the ticket index
# confirms Jan 2–30 at 4 PM. Jan 30 has its own movie-only ticket/caption.
NIRVANNA_SERIES_ID = "190098892"
NIRVANNA_FINAL_ID = "190100183"
NIRVANNA_SERIES_TITLE = "Nirvanna the Band the Show (Seasons 1 & 2)"
WILDWOOD_EVENT_ID = "189972323"
STRANGER_HOSTS = {"www.strangertickets.com", "strangertickets.com", "thestranger.boldtypetickets.com"}
# The distributor lists Dec 19, 7:30 PM with this identical ticket link.
# Match only the exact erroneous venue caption; never repair other dates by guess.
CORRECTED_SCREENINGS = {
    (
        "https://app.promotix.com/events/details/TO-ALL-THE-BOOKS-tickets",
        "SAT // 2.19 // 7:00 pm",
    ): (date(2026, 12, 19), "19:30"),
}  # https://www.antennareleasing.com/screenings


def _ticket_identity(url: str) -> tuple[str, str, bool] | None:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.username or parsed.password:
        return None
    if parsed.netloc == "app.promotix.com":
        match = re.fullmatch(r"/events/details/([\w-]+)-tickets(?:-\d+)?/?", parsed.path)
        if not match:
            return None
        slug = match[1]
        midnight = slug.casefold().startswith("midnight-movie---")
        title = slug.split("---", 1)[-1] if midnight else slug
    elif parsed.netloc in STRANGER_HOSTS:
        match = re.fullmatch(r"/events/(\d+)/([\w-]+)/?", unquote(parsed.path))
        if not match:
            return None
        slug, title, midnight = match[1], match[2], False
    else:
        return None
    name = title.replace("-", " ").title()
    name = re.sub(r"\b(To|In|The|Of)\b", lambda m: m[0].lower() if m.start() else m[0], name)
    special = {"Rex": "REX", "2001 A Space Odyssey": "2001: A Space Odyssey"}
    # The alternate official Stranger hostname uses the same event path.
    identity_host = "www.strangertickets.com" if parsed.hostname == "thestranger.boldtypetickets.com" else parsed.hostname
    return identity_host + parsed.path.rstrip("/").casefold(), special.get(name, name), midnight


def _screening_times(caption: str, start: date) -> list[tuple[date, str]]:
    items = [item.strip() for item in caption.split("//")]
    if len(items) != 3 or items[0][:3].casefold() not in WEEKDAYS:
        raise ValueError("expected weekday, date and time")
    weekday = WEEKDAYS.index(items[0][:3].casefold())
    match = DAY.fullmatch(items[1])
    if match:
        month, day, year = match.groups()
    else:
        named = MONTH_DAY.fullmatch(items[1])
        if not named or named[1].casefold() not in MONTHS:
            raise ValueError("missing recognized date")
        month, day, year = MONTHS[named[1].casefold()], named[2], named[3]
    if year is not None:
        year_number = int(year) + (2000 if len(year) == 2 else 0)
        local_date = date(year_number, int(month), int(day))
    else:
        candidates = []
        for y in (start.year - 1, start.year, start.year + 1):
            try:
                candidates.append(date(y, int(month), int(day)))
            except ValueError:
                pass
        if not candidates:
            raise ValueError("invalid date")
        local_date = min(candidates, key=lambda candidate: abs(candidate - start))
    if local_date.weekday() != weekday:
        raise ValueError("weekday and date disagree")
    times = []
    slots = items[2].split(",")
    for item in slots:
        item = item.strip()
        if item.casefold() == "midnight":
            # The caption's named weekday is the evening the show belongs to.
            times.append((local_date + timedelta(days=1), "00:00"))
            continue
        time_match = TIME.fullmatch(item) if len(slots) > 1 else TIME.match(item)
        if not time_match:
            raise ValueError("unconfirmed time")
        hour, minute, half = time_match.groups()
        if not 1 <= int(hour) <= 12 or not 0 <= int(minute) <= 59:
            raise ValueError("invalid time")
        times.append((local_date, f"{int(hour) % 12 + (12 if half.lower() == 'p' else 0):02d}:{minute}"))
    return times


def fetch_wflm(start_date: date, end_date: date, *, fetch=http_exchange, scraped_at=None):
    base = dict(
        source=SOURCE, window_start=start_date, window_end=end_date,
        scraped_at=scraped_at, theater_ids=load_registry_theater_ids(),
        program_strategy="canonical_detail_url", showtime_strategy="composite_program_theater_datetime",
    )
    try:
        status, payload, _ = fetch(SCHEDULE_URL, timeout=20)
    except (SourceHttpError, TimeoutError, OSError) as exc:
        return assemble_option_c(**base, screens=[], request_error=f"WFLM fetch failed: {exc}")
    if status != 200:
        return assemble_option_c(**base, screens=[], request_error=f"WFLM HTTP {status}")
    soup = BeautifulSoup(payload, "html.parser")
    cards = soup.select("figure:has(.gallery-caption-content)")
    if not cards or not soup.title or "The Egyptian" not in soup.title.get_text():
        return assemble_option_c(**base, screens=[], structural_error="WFLM schedule gallery missing")

    screens, rejected, warnings = [], [], []
    seen = set()
    # Do not double-list Jan 30 under the pass when the venue supplies a
    # distinct movie-only listing with the same time. No episode split guessed.
    final_listing_present = any(
        str(a.get("href", "")).startswith(f"https://www.strangertickets.com/events/{NIRVANNA_FINAL_ID}/")
        and f.select_one(".gallery-caption-content").get_text(" ", strip=True).casefold() == "saturday // jan 30 // 4:00pm"
        for f in cards if (a := f.find("a", href=True)) is not None
    )
    for figure in cards:
        caption = figure.select_one(".gallery-caption-content").get_text(" ", strip=True)
        a = figure.find("a", href=True)
        url = str(a["href"]).strip() if a else ""
        parsed = urlsplit(url)
        # Grand Illusion's own listing is authoritative for its times and tickets.
        if parsed.netloc in PARTNER_HOSTS and parsed.path.startswith("/film/"):
            continue
        if not url and re.search(r"to be announced", caption, re.I):
            warnings.append({"code": "unconfirmed_listing", "message": f"WFLM announcement not yet timed: {caption}"})
            continue
        try:
            if url.rstrip("/") == CLASSIFIED_CINEMA_LINK:
                # Official poster advertises an untitled, no-ticket mystery film.
                program_id, title, midnight_series = "classified-cinema", "Classified Cinema: Secret Movie", False
                ticket_url = None
            else:
                identity = _ticket_identity(url)
                if not identity:
                    raise ValueError("no supported event-specific ticket link")
                program_id, title, midnight_series = identity
                ticket_url = url
            identity_title = title
            correction = CORRECTED_SCREENINGS.get((url, caption))
            if parsed.netloc in STRANGER_HOSTS and parsed.path.startswith(f"/events/{NIRVANNA_SERIES_ID}/") and caption.casefold() == "saturdays throughout january // 4:00pm":
                # Explicit series pass advertised for all Saturdays in Jan 2027.
                # Jan 30's movie is separately advertised on the same gallery.
                title = identity_title = NIRVANNA_SERIES_TITLE
                screening_times = [(date(2027, 1, day), "16:00") for day in (2, 9, 16, 23)]
                if not final_listing_present:
                    screening_times.append((date(2027, 1, 30), "16:00"))
            elif parsed.netloc in STRANGER_HOSTS and parsed.path.startswith(f"/events/{WILDWOOD_EVENT_ID}/") and caption.casefold() == "thursday // jan 7 // 7:00 pm // sfcs awards and screening of wildwood":
                # The venue names the film; SFCS confirms the screening and Q&A.
                # The listed start is the award event, not a guessed film start.
                title, identity_title = "Wildwood (SFCS Awards and Q&A)", "Wildwood"
                screening_times = _screening_times("THURSDAY // JAN 7 2027 // 7:00 PM", start_date)
            else:
                screening_times = [correction] if correction else _screening_times(caption, start_date)
            if correction and start_date <= correction[0] <= end_date:
                local_date, time = correction
                warnings.append({
                    "code": "distributor_confirmed_time",
                    "message": f"{title}: use distributor-confirmed {local_date} {time} Pacific.",
                })
        except ValueError as exc:
            rejected.append({
                "code": "unresolved_wflm_listing",
                "message": f"{caption} ({url or 'no link'}): {exc}",
                "source_value": caption,
                "affects_completeness": True,
            })
            continue
        for local_date, time in screening_times:
            showing_id = f"{program_id}:{local_date}:{time}"
            if showing_id in seen or not start_date <= local_date <= end_date:
                continue
            seen.add(showing_id)
            img = figure.find("img")
            poster = str(img.get("data-src", "")) if img else ""
            if urlsplit(poster).netloc != "images.squarespace-cdn.com" or not poster.startswith("https://"):
                poster = None
            screens.append(Screen(
                program_id=program_id, source_title=title, identity_title=identity_title,
                program_url=url, showtime_id=showing_id, theater_id=THEATER_ID,
                theater_name=THEATER_NAME, local_date=local_date, local_time=time,
                ticket_url=ticket_url, poster_url=poster, showtime_raw={"caption": caption},
            ))
    # Galleries can roll over to next month's program before the current month
    # finishes. Preserve previously announced current-month showtimes rather
    # than treating their disappearance from a new-month gallery as a cancellation.
    current_month_covered = not screens or any(
        (s.local_date.year, s.local_date.month) == (start_date.year, start_date.month)
        for s in screens
    )
    if not current_month_covered:
        warnings.append({"code": "future_month_gallery", "message": "Gallery begins in a later month; preserve earlier cached screenings until their dates pass."})
    return assemble_option_c(
        **base, screens=screens, rejected=rejected, contract_warnings=warnings,
        structure_present=True, inspected_complete=current_month_covered,
        discovered_programs=len(screens) + len(rejected),
        pages_attempted=1, pages_succeeded=1,
    )
