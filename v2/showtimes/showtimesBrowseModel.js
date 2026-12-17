/**
 * Showtimes browse presentation model — film-grouped, filterable, live HomeData.
 */

import { formatRuntimeLabel } from '../home/shelfData.js';
import {
  formatCompactDateLabel,
  formatCompactDateRange,
} from '../explore/exploreCatalog.js';
import { formatPresentationLabel } from './canonicalScreening.js';
import { normalizeExternalTicketUrl } from '../ticket/externalTicketUrl.js';
import {
  opportunitySortableKey,
  parseLocalTimeMinutes,
  screeningBrowseDate,
  formatScreeningBrowseTime,
  MOVIE_NIGHT_CUTOFF_MINUTES,
  resolveBrowseDateBounds,
} from './showtimeEligibility.js';
import { enrichHomeFilm } from '../enrichment/enrichHomeFilm.js';
import {
  countActiveBrowseFilterDimensions,
  evaluateBrowseFilters,
} from './browseFilterEngine.js';
import { composeShowtimesFreshness } from './showtimesFreshness.js';
import {
  browseEmptyMessageForReason,
  normalizeBrowseFilters,
} from './browseFilterState.js';
import { formatBrowseDateSummaryPhrase } from './browseDateSortUtils.js';

export const SHOWTIMES_BROWSE_DATE_MODES = Object.freeze([
  Object.freeze({ id: 'today', label: 'Today' }),
  Object.freeze({ id: 'tomorrow', label: 'Tomorrow' }),
  Object.freeze({ id: 'week', label: 'This week' }),
]);

export const SHOWTIMES_BROWSE_TIME_RANGES = Object.freeze([
  Object.freeze({ id: 'any', label: 'Any time' }),
  Object.freeze({ id: 'morning', label: 'Before noon', minMin: MOVIE_NIGHT_CUTOFF_MINUTES, maxMin: 11 * 60 + 59 }),
  Object.freeze({
    id: 'afternoon',
    label: 'Afternoon',
    minMin: 12 * 60,
    maxMin: 16 * 60 + 59,
  }),
  Object.freeze({
    id: 'evening',
    label: 'Evening',
    minMin: 17 * 60,
    maxMin: 20 * 60 + 59,
  }),
  Object.freeze({
    id: 'late',
    label: 'Late night',
    minMin: 21 * 60,
    maxMin: 24 * 60 + MOVIE_NIGHT_CUTOFF_MINUTES - 1,
  }),
]);

export const SHOWTIMES_BROWSE_QUICK_START_ID = 'all-showtimes';

/** Hard cap for expanded All Showtimes film-card preview chips. */
export const BROWSE_EXPANDED_SHOWTIME_PREVIEW_LIMIT = 6;

/**
 * CTA copy for drilling into Film Showtimes from an expanded browse card.
 * @param {number} totalCount
 */
export function formatBrowseSeeAllShowtimesLabel(totalCount) {
  const n = Number.isFinite(totalCount) ? Math.max(0, Math.floor(totalCount)) : 0;
  return n === 1 ? 'See all 1 showtime' : `See all ${n} showtimes`;
}

/**
 * Pick up to `limit` showtimes from theater blocks with breadth-first rounds
 * (one slot per theater per round) so a single theater cannot monopolize.
 * @param {{ theaterId: string | null, theaterName: string, showtimes: object[] }[]} theaters
 * @param {number} limit
 */
function pickTheaterShowtimesWithBreadth(theaters, limit) {
  if (!Array.isArray(theaters) || limit <= 0) return [];
  /** @type {Map<string, object[]>} */
  const pickedByTheater = new Map();
  let picked = 0;
  let round = 0;
  while (picked < limit) {
    let added = false;
    for (const theater of theaters) {
      if (picked >= limit) break;
      const showtimes = Array.isArray(theater.showtimes) ? theater.showtimes : [];
      const next = showtimes[round];
      if (!next) continue;
      const key = theater.theaterId ?? theater.theaterName;
      const bucket = pickedByTheater.get(key) ?? [];
      bucket.push(next);
      pickedByTheater.set(key, bucket);
      picked += 1;
      added = true;
    }
    if (!added) break;
    round += 1;
  }
  return theaters
    .map((theater) => {
      const key = theater.theaterId ?? theater.theaterName;
      const showtimes = pickedByTheater.get(key);
      if (!showtimes?.length) return null;
      return {
        theaterId: theater.theaterId,
        theaterName: theater.theaterName,
        showtimes,
      };
    })
    .filter(Boolean);
}

/**
 * Build a capped expanded-card preview from full date→theater groups.
 * Dates stay chronological; within each date theaters get breadth before
 * additional slots fill from the same theater. Never mutates the input.
 * @param {object[]} dateGroups
 * @param {number} [limit]
 * @returns {{
 *   dateGroups: object[],
 *   previewShowtimeCount: number,
 *   totalShowtimeCount: number,
 *   hasMoreShowtimes: boolean,
 * }}
 */
export function selectBrowseExpandedShowtimePreview(
  dateGroups,
  limit = BROWSE_EXPANDED_SHOWTIME_PREVIEW_LIMIT,
) {
  const groups = Array.isArray(dateGroups) ? dateGroups : [];
  const totalShowtimeCount = groups.reduce((sum, group) => {
    const theaters = Array.isArray(group?.theaters) ? group.theaters : [];
    return (
      sum +
      theaters.reduce(
        (inner, theater) =>
          inner + (Array.isArray(theater?.showtimes) ? theater.showtimes.length : 0),
        0,
      )
    );
  }, 0);

  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  if (cap <= 0 || totalShowtimeCount === 0) {
    return {
      dateGroups: [],
      previewShowtimeCount: 0,
      totalShowtimeCount,
      hasMoreShowtimes: totalShowtimeCount > 0,
    };
  }

  let remaining = cap;
  /** @type {object[]} */
  const previewGroups = [];
  for (const group of groups) {
    if (remaining <= 0) break;
    const theaters = Array.isArray(group?.theaters) ? group.theaters : [];
    const previewTheaters = pickTheaterShowtimesWithBreadth(theaters, remaining);
    const taken = previewTheaters.reduce(
      (sum, theater) => sum + theater.showtimes.length,
      0,
    );
    if (taken === 0) continue;
    previewGroups.push({
      localDate: group.localDate,
      dateLabel: group.dateLabel,
      theaters: previewTheaters,
    });
    remaining -= taken;
  }

  const previewShowtimeCount = cap - remaining;
  return {
    dateGroups: previewGroups,
    previewShowtimeCount,
    totalShowtimeCount,
    hasMoreShowtimes: totalShowtimeCount > previewShowtimeCount,
  };
}

/**
 * @returns {{
 *   dateMode: 'today' | 'tomorrow' | 'week',
 *   theaterIds: string[],
 *   formatKeys: string[],
 *   timeRangeId: string,
 *   expandedFilmKey: string | null,
 *   scrollY: number,
 * }}
 */
export function createDefaultShowtimesBrowseUi() {
  return {
    dateMode: 'today',
    theaterIds: [],
    formatKeys: [],
    timeRangeId: 'any',
    expandedFilmKey: null,
    scrollY: 0,
  };
}

/**
 * @param {unknown} raw
 * @returns {{ key: string, label: string } | null}
 */
export function normalizeBrowseFormat(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const facing = formatPresentationLabel(trimmed);
  if (!facing) return null;
  return { key: facing.toLowerCase(), label: facing };
}

/**
 * @param {object} opportunity
 * @param {string} timeRangeId
 */
export function opportunityMatchesTimeRange(opportunity, timeRangeId) {
  if (!timeRangeId || timeRangeId === 'any') return true;
  const range = SHOWTIMES_BROWSE_TIME_RANGES.find((r) => r.id === timeRangeId);
  if (!range || range.minMin == null) return true;
  const mins = parseLocalTimeMinutes(opportunity.localTime);
  if (mins == null) return false;
  const movieNightMinutes = mins < MOVIE_NIGHT_CUTOFF_MINUTES ? mins + 24 * 60 : mins;
  return movieNightMinutes >= range.minMin && movieNightMinutes <= range.maxMin;
}

/**
 * @param {object[]} opportunities
 * @param {{
 *   theaterIds?: string[],
 *   formatKeys?: string[],
 *   timeRangeId?: string,
 * }} filters
 */
export function filterBrowseOpportunities(opportunities, filters = {}) {
  const theaterIds = Array.isArray(filters.theaterIds)
    ? filters.theaterIds.filter(Boolean)
    : [];
  const formatKeys = Array.isArray(filters.formatKeys)
    ? filters.formatKeys.map((k) => String(k).toLowerCase()).filter(Boolean)
    : [];
  const timeRangeId = filters.timeRangeId ?? 'any';
  const theaterSet = theaterIds.length ? new Set(theaterIds) : null;
  const formatSet = formatKeys.length ? new Set(formatKeys) : null;

  return opportunities.filter((opp) => {
    if (theaterSet && !theaterSet.has(opp.theaterId)) return false;
    if (!opportunityMatchesTimeRange(opp, timeRangeId)) return false;
    if (formatSet) {
      const labels = Array.isArray(opp.formatLabels) ? opp.formatLabels : [];
      const keys = labels
        .map((raw) => normalizeBrowseFormat(raw)?.key)
        .filter(Boolean);
      if (!keys.some((k) => formatSet.has(k))) return false;
    }
    return true;
  });
}

/**
 * @param {object[]} opportunities
 */
export function listBrowseTheaterFilterOptions(opportunities) {
  /** @type {Map<string, { id: string, label: string, count: number }>} */
  const map = new Map();
  for (const opp of opportunities) {
    const id = opp.theaterId;
    if (typeof id !== 'string' || !id) continue;
    const label = opp.theaterName || id;
    const prev = map.get(id);
    if (prev) prev.count += 1;
    else map.set(id, { id, label, count: 1 });
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * @param {object[]} opportunities
 */
export function listBrowseFormatFilterOptions(opportunities) {
  /** @type {Map<string, { key: string, label: string, count: number }>} */
  const map = new Map();
  for (const opp of opportunities) {
    for (const raw of opp.formatLabels ?? []) {
      const norm = normalizeBrowseFormat(raw);
      if (!norm) continue;
      const prev = map.get(norm.key);
      if (prev) prev.count += 1;
      else map.set(norm.key, { key: norm.key, label: norm.label, count: 1 });
    }
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
}

const SELECTED_FORMAT_LABELS = Object.freeze({
  '35mm': '35mm',
  '70mm': '70mm',
  imax: 'IMAX',
  'imax 70mm': 'IMAX 70mm',
  'dolby cinema': 'Dolby Cinema',
  'xl at amc': 'XL at AMC',
  'reald 3d': 'RealD 3D',
  'open captions': 'Open Captions',
  'audio description': 'Audio Description',
  'live score': 'Live Score',
});

/**
 * Keep pre-applied filters visible even when their current result count is zero.
 * This makes deep links from Formats & Experiences understandable and removable.
 * @param {{ key: string, label: string, count: number }[]} options
 * @param {string[]} selectedKeys
 */
export function ensureSelectedBrowseFormatOptions(options, selectedKeys) {
  const merged = [...options];
  const known = new Set(options.map((option) => option.key));
  for (const rawKey of selectedKeys) {
    const key = String(rawKey ?? '').trim().toLowerCase();
    if (!key || known.has(key)) continue;
    merged.push({
      key,
      label: SELECTED_FORMAT_LABELS[key] ?? rawKey,
      count: 0,
    });
    known.add(key);
  }
  return merged.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * @param {object} opportunity
 * @param {Map<string, object>} filmsByKey
 * @param {string} [timeFormatId]
 */
function toShowtimeRow(opportunity, filmsByKey, timeFormatId = '12h') {
  const film = filmsByKey.get(opportunity.filmKey);
  const formats = (opportunity.formatLabels ?? [])
    .map((raw) => normalizeBrowseFormat(raw))
    .filter(Boolean);
  const uniqueFormats = [];
  const seen = new Set();
  for (const f of formats) {
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    uniqueFormats.push(f);
  }
  const ticketUrl = normalizeExternalTicketUrl(opportunity.ticketUrl);
  return {
    opportunityKey: opportunity.opportunityKey,
    filmKey: opportunity.filmKey,
    theaterId: opportunity.theaterId ?? null,
    theaterName: opportunity.theaterName ?? 'Theater',
    localDate: opportunity.localDate,
    localTime: opportunity.localTime,
    browseDate: screeningBrowseDate(opportunity),
    timeDisplay: formatScreeningBrowseTime(opportunity, timeFormatId),
    sortableKey: opportunitySortableKey(opportunity),
    formatLabels: uniqueFormats.map((f) => f.label),
    formatKeys: uniqueFormats.map((f) => f.key),
    ticketUrl,
    filmTitle: film?.title ?? opportunity.filmKey,
  };
}

/**
 * Group filtered opportunities into film cards.
 * @param {object[]} opportunities
 * @param {object | null | undefined} homeData
 * @param {'today' | 'tomorrow' | 'week'} dateMode
 * @param {object | null | undefined} [enrichmentIndex]
 * @param {string} [timeFormatId]
 */
export function groupBrowseOpportunitiesByFilm(
  opportunities,
  homeData,
  dateMode,
  enrichmentIndex = null,
  timeFormatId = '12h',
) {
  const filmsByKey = new Map(
    (Array.isArray(homeData?.films) ? homeData.films : []).map((f) => [
      f.filmKey,
      f,
    ]),
  );

  /** @type {Map<string, object[]>} */
  const byFilm = new Map();
  for (const opp of opportunities) {
    const list = byFilm.get(opp.filmKey) ?? [];
    list.push(opp);
    byFilm.set(opp.filmKey, list);
  }

  /** @type {object[]} */
  const films = [];
  for (const [filmKey, opps] of byFilm) {
    const film = filmsByKey.get(filmKey);
    if (!film) continue;
    const rows = opps
      .map((o) => toShowtimeRow(o, filmsByKey, timeFormatId))
      .sort((a, b) => {
        if (a.sortableKey !== b.sortableKey) {
          return a.sortableKey < b.sortableKey ? -1 : 1;
        }
        return String(a.opportunityKey).localeCompare(String(b.opportunityKey));
      });

    /** @type {Map<string, object[]>} */
    const byDate = new Map();
    for (const row of rows) {
      const bucket = byDate.get(row.browseDate) ?? [];
      bucket.push(row);
      byDate.set(row.browseDate, bucket);
    }

    const dateGroups = [...byDate.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([localDate, dateRows]) => {
        /** @type {Map<string, object[]>} */
        const byTheater = new Map();
        for (const row of dateRows) {
          const tid = row.theaterId ?? row.theaterName;
          const bucket = byTheater.get(tid) ?? [];
          bucket.push(row);
          byTheater.set(tid, bucket);
        }
        const theaters = [...byTheater.values()].map((theaterRows) => ({
          theaterId: theaterRows[0].theaterId,
          theaterName: theaterRows[0].theaterName,
          showtimes: theaterRows,
        }));
        return {
          localDate,
          dateLabel: formatCompactDateLabel(localDate),
          theaters,
        };
      });

    const theaterIds = new Set(rows.map((r) => r.theaterId).filter(Boolean));
    const enriched = enrichHomeFilm(film, enrichmentIndex, 'showtimes', homeData);
    const preview = selectBrowseExpandedShowtimePreview(dateGroups);
    films.push({
      filmKey,
      filmId: enriched.filmId ?? film.filmId ?? null,
      parentFilmKey: film.parentFilmKey ?? null,
      title: enriched.displayTitle ?? film.title,
      posterUrl: enriched.posterUrl,
      runtimeMin: enriched.runtimeMin,
      runtimeLabel: formatRuntimeLabel(enriched.runtimeMin),
      ratingLabel: enriched.usCertification,
      year: enriched.canonicalYear,
      genreLine: enriched.genreLine,
      earliestSortable: rows[0]?.sortableKey ?? '',
      earliestTimeDisplay: rows[0]?.timeDisplay ?? '',
      showtimeCount: rows.length,
      theaterCount: theaterIds.size,
      dateGroups,
      previewDateGroups: preview.dateGroups,
      previewShowtimeCount: preview.previewShowtimeCount,
      hasMoreShowtimes: preview.hasMoreShowtimes,
      seeAllShowtimesLabel: preview.hasMoreShowtimes
        ? formatBrowseSeeAllShowtimesLabel(rows.length)
        : null,
      // Flat list for simple Today/Tomorrow rendering
      showtimes: rows,
    });
  }

  films.sort((a, b) => {
    if (a.earliestSortable !== b.earliestSortable) {
      return a.earliestSortable < b.earliestSortable ? -1 : 1;
    }
    return String(a.title).localeCompare(String(b.title));
  });

  return films;
}

/**
 * Full browse page presentation.
 * Filtered opportunity set comes from evaluateBrowseFilters (single engine path).
 * @param {object | null | undefined} homeData
 * @param {ReturnType<typeof createDefaultShowtimesBrowseUi> | object} [ui]
 * @param {{
 *   now?: Date | (() => Date),
 *   enrichmentIndex?: object | null,
 *   timeFormatId?: string,
 *   storage?: Storage | null,
 * }} [options]
 */
export function buildShowtimesBrowsePresentation(
  homeData,
  ui = createDefaultShowtimesBrowseUi(),
  options = {},
) {
  const now = options.now ?? new Date();
  const enrichmentIndex = options.enrichmentIndex ?? null;
  const timeFormatId =
    typeof options.timeFormatId === 'string' && options.timeFormatId
      ? options.timeFormatId
      : '12h';
  const storage = options.storage ?? null;

  const filters = normalizeBrowseFilters(ui, now);
  const dateMode = filters.dateSelection.mode;
  const window = resolveBrowseDateBounds(filters.dateSelection, now);
  const evaluation = evaluateBrowseFilters(homeData, filters, {
    now,
    enrichmentIndex,
    timeFormatId,
    storage,
  });

  const theaterOptions = listBrowseTheaterFilterOptions(
    evaluation.eligibleOpportunities,
  );
  const formatOptions = ensureSelectedBrowseFormatOptions(
    listBrowseFormatFilterOptions(evaluation.eligibleOpportunities),
    filters.formatKeys,
  );

  const legacyFilters = {
    theaterIds: filters.theaterIds,
    formatKeys: filters.formatKeys,
    timeRangeId:
      filters.time.preset === 'custom' ? 'any' : filters.time.preset,
  };

  const activeFilterCount = countActiveBrowseFilterDimensions(filters);
  const hasActiveFilters = activeFilterCount > 0;
  const emptyMessage = browseEmptyMessageForReason(
    evaluation.emptyReason,
    filters.dateSelection.mode,
  );

  const dateModeMeta = SHOWTIMES_BROWSE_DATE_MODES.find((m) => m.id === dateMode);
  let windowLabel = dateModeMeta?.label ?? 'Showtimes';
  if (dateMode === 'week') {
    windowLabel = `${formatCompactDateRange(window.startDate, window.endDate)}`;
  } else if (dateMode === 'today' || dateMode === 'tomorrow') {
    windowLabel = formatCompactDateLabel(window.startDate);
  } else if (dateMode === 'range') {
    windowLabel = formatBrowseDateSummaryPhrase(filters.dateSelection);
  }

  return {
    dateMode,
    window,
    windowLabel,
    eligibleCount: evaluation.eligibleOpportunities.length,
    filteredCount: evaluation.resultCount,
    filmCount: evaluation.filmCount,
    films: evaluation.filmGroups,
    theaterOptions,
    formatOptions,
    timeRangeOptions: SHOWTIMES_BROWSE_TIME_RANGES,
    filters: legacyFilters,
    appliedFilters: filters,
    evaluation,
    emptyReason: evaluation.emptyReason,
    activeFilterCount,
    hasActiveFilters,
    emptyMessage,
    showResetFilters: Boolean(
      emptyMessage && hasActiveFilters && evaluation.eligibleOpportunities.length > 0,
    ),
    freshness: composeShowtimesFreshness(homeData, { now }),
  };
}
