"""One Pacific calendar date for a production showtime refresh."""

from __future__ import annotations

import os
from datetime import date, datetime
from zoneinfo import ZoneInfo

SERVICE_DATE_ENV = "REEL_SEATTLE_SERVICE_DATE"
SEATTLE = ZoneInfo("America/Los_Angeles")


def service_date(*, now: datetime | None = None) -> date:
    """Read the run's pinned date or derive Seattle's date for a standalone run."""
    override = os.environ.get(SERVICE_DATE_ENV)
    if override is not None:
        pinned = date.fromisoformat(override)
        if pinned.isoformat() != override:
            raise ValueError(f"{SERVICE_DATE_ENV} must be YYYY-MM-DD")
        return pinned
    if now is None:
        now = datetime.now(SEATTLE)
    if now.utcoffset() is None:
        raise ValueError("The service-date clock must be timezone-aware")
    return now.astimezone(SEATTLE).date()


if __name__ == "__main__":
    print(service_date().isoformat())
