/**
 * Film Detail view-models — honest signals from HomeData only.
 * No fabricated synopsis, year, director, Letterboxd ranks, or thematic tags.
 */

import { addIsoDays, pacificDateString } from '../explore/exploreCatalog.js';
import { formatRuntimeLabel } from '../home/shelfData.js';
import { formatLocalDateLabel } from '../topOpportunities/topOpportunityFormat.js';
import {
  compareScreeningsByStart,
  formatPresentationLabel,
  isActionableScreening,
  resolveClock,
  scheduleScreeningState,
} from '../showtimes/canonicalScreening.js';
import { isAccessibilityFormatLabel } from '../formatsExperiences/formatNormalize.js';
import { formatScreeningBrowseTime, screeningBrowseDate, seattleMovieNight } from '../showtimes/showtimeEligibility.js';
import { unresolvedProgramLabel } from './unresolvedProgramLabels.js';
import {
  buildDepartureTimingPresentation,
  findLeavingSoonEntryForFilm,
} from './departureTiming.js';
import { formatShelfDetailMonthDay } from '../homeShelfDetail/formatShelfDetailMonthDay.js';

const PREMIUM_FORMAT_HINTS = Object.freeze([
  '70mm',
  'imax',
  'dolby',
  '35mm',
  '4dx',
  'screenx',
]);

/** Preview cap for Why see it now before “See all” expands the full list. */
export const WHY_SEE_IT_PREVIEW_LIMIT = 4;

/**
 * Labels present on every showtime in a theater group (Film Showtimes pattern).
 * @param {{ formatLabel?: string | null, screeningVariantLabel?: string | null }[]} times
 * @returns {string[]}
 */
function computeSharedShowtimeChips(times) {
  if (!Array.isArray(times) || times.length === 0) return [];
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const time of times) {
    const labels = [time.screeningVariantLabel, time.formatLabel].filter(
      Boolean,
    );
    for (const label of new Set(labels)) {
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count === times.length)
    .map(([label]) => label);
}

/**
 * @param {object | null} homeData
 * @param {string} filmKey
 */
export function resolveFilm(homeData, filmKey) {
  const films = Array.isArray(homeData?.films) ? homeData.films : [];
  const key = typeof filmKey === 'string' ? filmKey.trim() : '';
  if (!key) return null;
  const direct =
    films.find((f) => f.filmKey === key) ??
    films.find(
      (f) =>
        Array.isArray(f.aliasKeys) &&
        f.aliasKeys.some((alias) => alias === key),
    ) ??
    null;
  if (!direct) return null;
  // Prefer the parent/standard film row for special-screening keys so Film Detail
  // uses the canonical title while still retaining the entry filmKey.
  const parentKey =
    typeof direct.parentFilmKey === 'string' && direct.parentFilmKey.trim()
      ? direct.parentFilmKey.trim()
      : null;
  if (parentKey && parentKey !== direct.filmKey) {
    const parent = films.find((f) => f.filmKey === parentKey) ?? null;
    if (parent) {
      return {
        ...parent,
        // Keep entry key for nav, but expose parent presentation fields.
        entryFilmKey: direct.filmKey,
        screeningVariantType: direct.screeningVariantType ?? null,
        isSpecialScreening: direct.isSpecialScreening === true,
      };
    }
  }
  return {
    ...direct,
    entryFilmKey: key !== direct.filmKey ? key : direct.filmKey,
  };
}

/**
 * Family keys that share a parent presentation or canonical filmId.
 * @param {object | null} homeData
 * @param {string} filmKey
 * @returns {Set<string>}
 */
export function resolveFilmFamilyKeys(homeData, filmKey) {
  const films = Array.isArray(homeData?.films) ? homeData.films : [];
  const key = typeof filmKey === 'string' ? filmKey.trim() : '';
  const seed =
    films.find((f) => f.filmKey === key) ??
    films.find(
      (f) =>
        Array.isArray(f.aliasKeys) &&
        f.aliasKeys.some((alias) => alias === key),
    ) ??
    null;
  /** @type {Set<string>} */
  const keys = new Set(key ? [key] : []);
  if (!seed) return keys;

  const parentKey =
    (typeof seed.parentFilmKey === 'string' && seed.parentFilmKey.trim()) ||
    seed.filmKey;
  const filmId =
    typeof seed.filmId === 'string' && seed.filmId.startsWith('tmdb:')
      ? seed.filmId
      : null;

  keys.add(seed.filmKey);
  if (Array.isArray(seed.aliasKeys)) {
    for (const alias of seed.aliasKeys) {
      if (typeof alias === 'string' && alias.trim()) keys.add(alias.trim());
    }
  }

  for (const film of films) {
    if (film.filmKey === parentKey || film.parentFilmKey === parentKey) {
      keys.add(film.filmKey);
      if (Array.isArray(film.aliasKeys)) {
        for (const alias of film.aliasKeys) {
          if (typeof alias === 'string' && alias.trim()) keys.add(alias.trim());
        }
      }
    }
    if (filmId && film.filmId === filmId) {
      keys.add(film.filmKey);
      if (Array.isArray(film.aliasKeys)) {
        for (const alias of film.aliasKeys) {
          if (typeof alias === 'string' && alias.trim()) keys.add(alias.trim());
        }
      }
    }
  }
  return keys;
}

/**
 * @param {object | null} homeData
 * @param {string} filmKey
 */
export function listFilmOpportunities(homeData, filmKey) {
  const family = resolveFilmFamilyKeys(homeData, filmKey);
  return (Array.isArray(homeData?.opportunities) ? homeData.opportunities : [])
    .filter((opp) => family.has(opp.filmKey))
    .slice()
    .sort(compareScreeningsByStart);
}

/**
 * Best Way opportunity: prefer emphasized entry key when still valid, else
 * earliest upcoming; soft-prefer premium formats among same-day earliest.
 *
 * @param {object | null} homeData
 * @param {string} filmKey
 * @param {string | null} [emphasizedOpportunityKey]
 * @param {{ now?: Date | (() => Date) }} [options]
 */
export function selectBestOpportunity(
  homeData,
  filmKey,
  emphasizedOpportunityKey = null,
  options = {},
) {
  const now = options.now ?? new Date();
  const opps = listFilmOpportunities(homeData, filmKey);
  if (opps.length === 0) return null;
  const actionable = opps.filter((row) => isActionableScreening(row, now));
  if (emphasizedOpportunityKey) {
    const hit = actionable.find(
      (o) => o.opportunityKey === emphasizedOpportunityKey,
    );
    if (hit) return hit;
  }
  const scored = [...actionable].sort((a, b) => {
    const pa = premiumScore(a);
    const pb = premiumScore(b);
    if (pa !== pb) return pb - pa;
    return compareScreeningsByStart(a, b);
  });
  return scored[0] ?? null;
}

function premiumScore(opp) {
  const tags = (opp.formatLabels ?? []).map((t) => String(t).toLowerCase());
  let score = 0;
  for (const hint of PREMIUM_FORMAT_HINTS) {
    if (tags.some((t) => t.includes(hint))) score += 2;
  }
  return score;
}

/**
 * Split format labels into distinctive presentation vs accessibility.
 * @param {object} opportunity
 * @returns {{ presentation: string[], accessibility: string[] }}
 */
function splitOpportunityFormatLabels(opportunity) {
  const rawLabels = Array.isArray(opportunity?.formatLabels)
    ? opportunity.formatLabels
    : [];
  const exhibitorHint =
    typeof opportunity?.theaterName === 'string' ? opportunity.theaterName : null;
  /** @type {string[]} */
  const presentation = [];
  /** @type {string[]} */
  const accessibility = [];
  const seen = new Set();
  for (const raw of rawLabels) {
    const label = formatPresentationLabel(raw);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isAccessibilityFormatLabel(raw, { exhibitorHint })) {
      accessibility.push(label);
    } else {
      presentation.push(label);
    }
  }
  return { presentation, accessibility };
}

/**
 * Showtime-row format label: prefer distinctive presentation, then accessibility.
 * Accessibility remains visible on the specific showtime when that is all it has.
 * @param {object} opportunity
 */
export function opportunityFormatLabel(opportunity) {
  const { presentation, accessibility } = splitOpportunityFormatLabels(opportunity);
  // Keep all non-accessibility presentation tags visible (e.g. Dolby + Infinity Vision).
  if (presentation.length > 0) return presentation.join(' · ');
  return accessibility[0] ?? null;
}

/**
 * Film-level / hero presentation identity — never AD/OC/CC alone.
 * @param {object | null | undefined} opportunity
 */
export function opportunityHeroFormatLabel(opportunity) {
  if (!opportunity) return null;
  return splitOpportunityFormatLabels(opportunity).presentation[0] ?? null;
}

/**
 * Human label for structured screening variant types.
 * @param {string | null | undefined} variantType
 * @param {object} [opportunity]
 * @returns {string | null}
 */
export function screeningVariantLabel(variantType, opportunity = null) {
  void opportunity;
  if (typeof variantType !== 'string' || !variantType.trim()) return null;
  const key = variantType.trim().toLowerCase();

  const labels = {
    sensory_friendly: 'Sensory Friendly',
    open_caption: 'Open Captions',
    closed_caption: 'Closed Captions',
    audio_description: 'Audio Description',
    fan_event: 'Fan Event',
    early_access: 'Early Access',
    sing_along: 'Sing-Along',
    anniversary: 'Anniversary',
    premiere: 'Premiere',
    special_event: 'Special Event',
    dubbed: 'Dubbed',
    subtitled: 'Subtitled',
    none: null,
  };
  if (key in labels) return labels[key];
  return key
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Database-derived Why See It signals (no editorial invention).
 * @param {object | null} homeData
 * @param {object} film
 * @param {{ todayIso?: string | null }} [options]
 * @returns {{ id: string, type: string, primary: string, secondary: string | null, tone: string }[]}
 */
export function buildWhySeeItSignals(homeData, film, options = {}) {
  if (!film?.filmKey) return [];
  const opps = listFilmOpportunities(homeData, film.filmKey);
  const today =
    typeof options.todayIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.todayIso.trim())
      ? options.todayIso.trim()
      : pacificDateString();
  const theaters = new Set(opps.map((o) => o.theaterId).filter(Boolean));
  const formatVenueMap = new Map();
  for (const opp of opps) {
    for (const raw of opp.formatLabels ?? []) {
      const label = formatPresentationLabel(raw);
      if (!label) continue;
      if (!formatVenueMap.has(label)) formatVenueMap.set(label, new Set());
      if (opp.theaterId) formatVenueMap.get(label).add(opp.theaterId);
    }
  }

  /** @type {{ id: string, type: string, primary: string, secondary: string | null, tone: string, icon?: string }[]} */
  const signals = [];

  const leavingEntry = findLeavingSoonEntryForFilm(
    film,
    homeData?.leavingSoon?.entries,
  );
  const departureTiming = buildDepartureTimingPresentation(leavingEntry, {
    todayIso: today,
  });
  if (departureTiming) {
    signals.push({
      id: 'departure-timing',
      type: 'departure_timing',
      primary: departureTiming.primaryLabel,
      secondary: departureTiming.secondaryLabel,
      tone: 'coral',
      icon: 'calendar',
      departureTiming,
    });
  }

  const newly = (Array.isArray(homeData?.newlyAdded) ? homeData.newlyAdded : []).find(
    (e) => e.filmKey === film.filmKey,
  );
  if (newly || opps.some((o) => o.isNewlyAdded)) {
    signals.push({
      id: 'newly-added',
      type: 'newly_added',
      primary: 'Newly added',
      secondary: newly?.firstObservedAt
        ? `First seen ${formatLocalDateLabel(newly.firstObservedAt) ?? newly.firstObservedAt}`
        : 'Recently appeared in Seattle listings',
      tone: 'violet',
      icon: 'spark',
    });
  }

  for (const [label, venueSet] of formatVenueMap) {
    const lower = label.toLowerCase();
    const isPremium = PREMIUM_FORMAT_HINTS.some((h) => lower.includes(h));
    if (!isPremium) continue;
    const n = venueSet.size;
    signals.push({
      id: `format-${label}`,
      type: 'special_format',
      primary:
        n === 1
          ? `${label} presentation`
          : `${label} at ${n} venues`,
      secondary:
        n === 1
          ? 'Limited local presentation'
          : `Showing at ${n} Seattle-area venues`,
      tone: lower.includes('70') || lower.includes('imax') ? 'violet' : 'cyan',
      icon: 'spark',
    });
  }

  if (theaters.size === 1) {
    const onlyId = [...theaters][0];
    const name =
      opps.find((o) => o.theaterId === onlyId)?.theaterName ?? 'one venue';
    signals.push({
      id: 'only-venue',
      type: 'limited_venue',
      primary: `Only at ${name}`,
      secondary: 'Single-venue engagement in the current window',
      tone: 'cyan',
      icon: 'building',
    });
  } else if (theaters.size > 1 && theaters.size <= 3) {
    signals.push({
      id: 'few-venues',
      type: 'limited_venue',
      primary: `${theaters.size} venues in Seattle`,
      secondary: 'Limited theatrical footprint right now',
      tone: 'cyan',
      icon: 'building',
    });
  }

  const future = opps.filter((o) => o.localDate >= today);
  if (future.length > 0 && future.length <= 5) {
    const last = future[future.length - 1];
    const throughLabel = last?.localDate
      ? formatShelfDetailMonthDay(last.localDate) ??
        formatLocalDateLabel(last.localDate)
      : null;
    const bookedThrough = departureTiming?.bookedThroughDate
      ? formatShelfDetailMonthDay(departureTiming.bookedThroughDate)
      : null;
    // When departure timing already states the booked-through date, keep the
    // screening-count scarcity line but drop the redundant "Through …" date.
    const secondary =
      throughLabel && bookedThrough && throughLabel === bookedThrough
        ? null
        : throughLabel
          ? `Through ${throughLabel}`
          : null;
    signals.push({
      id: 'screenings-left',
      type: 'scarcity',
      primary:
        future.length === 1
          ? '1 screening left'
          : `${future.length} screenings left`,
      secondary,
      tone: 'coral',
      icon: 'calendar',
    });
  }

  if (opps.some((o) => o.isSpecialScreening)) {
    signals.push({
      id: 'special-screening',
      type: 'special_event',
      primary: 'Special screening',
      secondary: 'Marked as a special presentation in source data',
      tone: 'gold',
      icon: 'star',
    });
  }

  // Departure timing first when present; then format/scarcity/newly/venue.
  const order = {
    departure_timing: 0,
    special_format: 1,
    scarcity: 2,
    newly_added: 3,
    limited_venue: 4,
    special_event: 5,
  };
  signals.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));

  // Dedupe by primary text
  const seen = new Set();
  return signals.filter((s) => {
    if (seen.has(s.primary)) return false;
    seen.add(s.primary);
    return true;
  });
}

/**
 * @param {object} opportunity
 * @param {object | null} film
 * @param {object | null} [homeData]
 */
export function buildBestWayCard(opportunity, film, homeData = null) {
  if (!opportunity) return null;
  const today = pacificDateString();
  const formatLabel = opportunityHeroFormatLabel(opportunity);
  const dateLabel =
    opportunity.localDate === today
      ? 'Today'
      : formatLocalDateLabel(opportunity.localDate);
  const facts = [];
  const tags = (opportunity.formatLabels ?? []).map((t) => String(t).toLowerCase());
  const isPremium = PREMIUM_FORMAT_HINTS.some((h) =>
    tags.some((t) => t.includes(h)),
  );
  if (isPremium && formatLabel) {
    facts.push({ id: 'format', label: 'Premier format', icon: 'star' });
  }
  if ((film?.theaterCount ?? 0) === 1) {
    facts.push({ id: 'only', label: 'Only local venue', icon: 'building' });
  }
  // Distance is not available in public artifacts — prefer neighborhood when present.
  const theaterMeta =
    homeData?.theatersById?.[opportunity.theaterId] ??
    (Array.isArray(homeData?.theaters)
      ? homeData.theaters.find((t) => t.id === opportunity.theaterId)
      : null);
  const neighborhood =
    asTrimmed(theaterMeta?.neighborhood) ??
    asTrimmed(opportunity.neighborhood);
  if (neighborhood) {
    facts.push({ id: 'place', label: neighborhood, icon: 'pin' });
  }
  if (opportunity.isNewlyAdded && facts.length < 3) {
    facts.push({ id: 'new', label: 'Newly listed', icon: 'spark' });
  }
  if (opportunity.isSpecialScreening && facts.length < 3) {
    facts.push({ id: 'special', label: 'Special engagement', icon: 'spark' });
  }

  return {
    opportunityKey: opportunity.opportunityKey,
    filmKey: opportunity.filmKey,
    formatLabel: formatLabel ?? 'Standard',
    theaterName: opportunity.theaterName ?? 'Theater',
    presentationLabel: formatLabel
      ? `${formatLabel} presentation`
      : 'Theatrical presentation',
    whenLabel: [dateLabel, opportunity.timeDisplay].filter(Boolean).join(' · '),
    facts: facts.slice(0, 3),
    ticketUrl: opportunity.ticketUrl ?? null,
    /** Non-ticket context only — never a ticket-action fallback. */
    sourceUrl: opportunity.sourceUrl ?? null,
  };
}

function asTrimmed(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/**
 * Compact venue mark for Today’s Showtimes rows (no invented logos).
 * @param {string | null | undefined} theaterName
 * @param {string | null | undefined} theaterId
 */
export function buildVenueMark(theaterName, theaterId = null) {
  const name = String(theaterName ?? '').trim();
  const lower = name.toLowerCase();
  let label = 'TH';
  let accent = 'neutral';
  if (lower.includes('siff')) {
    label = 'SIFF';
    accent = 'violet';
  } else if (lower.includes('amc')) {
    label = 'AMC';
    accent = 'coral';
  } else if (lower.includes('regal')) {
    label = 'RGL';
    accent = 'cyan';
  } else if (lower.includes('central')) {
    label = 'CEN';
    accent = 'gold';
  } else if (lower.includes('northwest') || lower.includes('nwff')) {
    label = 'NW';
    accent = 'cyan';
  } else if (name) {
    const words = name.split(/\s+/).filter(Boolean);
    label = words
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 3);
  }
  // Deterministic accent fallback from id when still neutral.
  if (accent === 'neutral' && theaterId) {
    const tones = ['violet', 'cyan', 'gold', 'coral'];
    let hash = 0;
    for (let i = 0; i < theaterId.length; i += 1) {
      hash = (hash + theaterId.charCodeAt(i) * (i + 1)) % tones.length;
    }
    accent = tones[hash];
  }
  return { label, accent };
}

/**
 * Cap visible time chips while guaranteeing actionable showtimes stay visible.
 * Prefer upcoming performances; fill remaining slots with the nearest started times.
 * @param {object[]} times chronological
 * @param {number} [limit]
 */
export function selectVisibleShowtimes(times, limit = 3) {
  if (!Array.isArray(times) || times.length === 0) return [];
  const sortKey = (time) => `${time.localDate ?? ''}T${time.localTime ?? time.timeDisplay ?? ''}`;
  const compareTimes = (a, b) => sortKey(a).localeCompare(sortKey(b));
  const sorted = times.slice().sort(compareTimes);
  if (sorted.length <= limit) return sorted;

  const actionable = sorted.filter((time) => time.actionable !== false);
  const started = sorted.filter((time) => time.actionable === false);

  if (actionable.length === 0) return sorted.slice(0, limit);
  if (actionable.length >= limit) return actionable.slice(0, limit);

  const need = limit - actionable.length;
  const fillers = started.slice(Math.max(0, started.length - need));
  return [...fillers, ...actionable].sort(compareTimes);
}

/**
 * Showtimes for one Pacific calendar date, grouped by theater.
 * @param {object | null} homeData
 * @param {string} filmKey
 * @param {string} localDate
 * @param {string | null} [emphasizedOpportunityKey]
 * @param {{ timeFormatId?: string, now?: Date | (() => Date) }} [options]
 */
export function buildShowtimesForDate(
  homeData,
  filmKey,
  localDate,
  emphasizedOpportunityKey = null,
  options = {},
) {
  const timeFormatId =
    typeof options.timeFormatId === 'string' && options.timeFormatId
      ? options.timeFormatId
      : '12h';
  const date =
    typeof localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(localDate)
      ? localDate
      : seattleMovieNight(options.now);
  const opps = listFilmOpportunities(homeData, filmKey)
    .filter((o) => screeningBrowseDate(o) === date)
    .slice()
    .sort(compareScreeningsByStart);
  const byTheater = new Map();
  for (const opp of opps) {
    const id = opp.theaterId ?? opp.theaterName ?? opp.opportunityKey;
    if (!byTheater.has(id)) {
      byTheater.set(id, {
        theaterId: opp.theaterId ?? id,
        theaterName: opp.theaterName ?? 'Theater',
        times: [],
      });
    }
    const row = byTheater.get(id);
    const label = opportunityFormatLabel(opp);
    const variant = screeningVariantLabel(opp.screeningVariantType, opp);
    const state = scheduleScreeningState(opp, options.now);
    row.times.push({
      opportunityKey: opp.opportunityKey,
      screeningId: opp.screeningId ?? opp.opportunityKey,
      timeDisplay: formatScreeningBrowseTime(opp, timeFormatId),
      localTime: opp.localTime ?? null,
      localDate: opp.localDate,
      emphasized:
        state.actionable && opp.opportunityKey === emphasizedOpportunityKey,
      ticketUrl: state.actionable ? opp.ticketUrl ?? null : null,
      screeningVariantType: opp.screeningVariantType ?? null,
      screeningVariantLabel: variant,
      formatLabel: label,
      isSpecialScreening: opp.isSpecialScreening === true,
      past: state.past,
      actionable: state.actionable,
      stateLabel: state.stateLabel,
    });
  }

  const rows = [...byTheater.values()]
    .map((row) => {
      const mark = buildVenueMark(row.theaterName, row.theaterId);
      const sortedTimes = row.times;
      const sharedChips = computeSharedShowtimeChips(sortedTimes);
      const sharedSet = new Set(sharedChips);
      const timesWithDetail = sortedTimes.map((time) => {
        const distinct = [time.screeningVariantLabel, time.formatLabel].filter(
          (chip) => chip && !sharedSet.has(chip),
        );
        return {
          ...time,
          detailLabel: distinct.length
            ? [...new Set(distinct)].join(' · ')
            : null,
        };
      });
      const visible = selectVisibleShowtimes(timesWithDetail, 3);
      return {
        theaterId: row.theaterId,
        theaterName: row.theaterName,
        venueMark: mark.label,
        accent: mark.accent,
        formatChips: sharedChips.slice(0, 3),
        times: visible,
        extraTimeCount: Math.max(0, timesWithDetail.length - visible.length),
        totalTimes: timesWithDetail.length,
      };
    })
    .sort((a, b) => String(a.theaterName).localeCompare(String(b.theaterName)));

  return {
    localDate: date,
    rows,
    empty: rows.length === 0,
  };
}

/**
 * Today's showtimes grouped by theater (Pacific local date).
 * @param {object | null} homeData
 * @param {string} filmKey
 * @param {string | null} [emphasizedOpportunityKey]
 * @param {{ timeFormatId?: string, now?: Date | (() => Date) }} [options]
 */
export function buildTodaysShowtimes(
  homeData,
  filmKey,
  emphasizedOpportunityKey = null,
  options = {},
) {
  const today = pacificDateString(resolveClock(options.now));
  return buildShowtimesForDate(
    homeData,
    filmKey,
    today,
    emphasizedOpportunityKey,
    options,
  );
}

/**
 * Film Detail showtime section with late-night / next-date fallback.
 * @param {object | null} homeData
 * @param {string} filmKey
 * @param {string | null} [emphasizedOpportunityKey]
 * @param {{ timeFormatId?: string, now?: Date | (() => Date) }} [options]
 */
export function composeFilmDetailTodaySection(
  homeData,
  filmKey,
  emphasizedOpportunityKey = null,
  options = {},
) {
  const now = resolveClock(options.now);
  const movieNight = seattleMovieNight(now);
  const allOpps = listFilmOpportunities(homeData, filmKey);
  const actionable = allOpps.filter((opp) => isActionableScreening(opp, now));
  const today = actionable.some((opp) => screeningBrowseDate(opp) === movieNight)
    ? movieNight
    : pacificDateString(now);
  const tomorrow = addIsoDays(today, 1);

  if (actionable.length === 0) {
    return {
      mode: 'none_upcoming',
      localDate: today,
      rows: [],
      empty: true,
      emptyMessage: 'No upcoming showtimes currently scheduled',
      fallback: null,
    };
  }

  const actionableToday = actionable.filter((opp) => screeningBrowseDate(opp) === today);
  if (actionableToday.length > 0) {
    const built = buildShowtimesForDate(
      homeData,
      filmKey,
      today,
      emphasizedOpportunityKey,
      options,
    );
    return {
      mode: 'active',
      localDate: today,
      rows: built.rows,
      empty: false,
      emptyMessage: null,
      fallback: null,
    };
  }

  const emptyTodayMessage = 'No more showtimes today';
  const actionableTomorrow = actionable.filter(
    (opp) => screeningBrowseDate(opp) === tomorrow,
  );
  if (actionableTomorrow.length > 0) {
    const built = buildShowtimesForDate(
      homeData,
      filmKey,
      tomorrow,
      emphasizedOpportunityKey,
      options,
    );
    const monthDay = formatShelfDetailMonthDay(tomorrow) ?? tomorrow;
    return {
      mode: 'finished_with_fallback',
      localDate: today,
      rows: [],
      empty: true,
      emptyMessage: emptyTodayMessage,
      fallback: {
        kind: 'tomorrow',
        localDate: tomorrow,
        title: tomorrow === pacificDateString(now) ? `Later today, ${monthDay}` : `Tomorrow, ${monthDay}`,
        rows: built.rows,
      },
    };
  }

  const nextDate = [...new Set(actionable.map(screeningBrowseDate))]
    .filter((date) => typeof date === 'string')
    .sort()[0];
  const built = buildShowtimesForDate(
    homeData,
    filmKey,
    nextDate,
    emphasizedOpportunityKey,
    options,
  );
  const dateLabel = formatLocalDateLabel(nextDate) ?? nextDate;
  return {
    mode: 'finished_with_fallback',
    localDate: today,
    rows: [],
    empty: true,
    emptyMessage: emptyTodayMessage,
    fallback: {
      kind: 'next',
      localDate: nextDate,
      title: `Next showtimes · ${dateLabel}`,
      rows: built.rows,
    },
  };
}

/**
 * Hero view-model — enrichment fields filled by composeFilmDetailPresentation
 * via shared resolveCanonicalFilmPresentation (exact filmId join).
 * @param {object | null} film
 * @param {object | null} bestOpp
 */
export function buildFilmHero(film, bestOpp) {
  if (!film) return null;
  const badges = [];
  const formatLabel = opportunityHeroFormatLabel(bestOpp);
  if (formatLabel) {
    badges.push({ id: 'fmt', label: formatLabel.toUpperCase(), tone: 'neutral' });
  }
  // Reviewed non-TMDB programs/events: light distinction only when filmId is absent.
  const programLabel = unresolvedProgramLabel(film);
  if (programLabel) {
    badges.push({
      id: 'program',
      label: programLabel.toUpperCase(),
      tone: 'neutral',
    });
  }
  return {
    filmKey: film.filmKey,
    filmId: film.filmId ?? null,
    title: film.parentDisplayTitle || film.title,
    posterUrl: film.posterUrl ?? null,
    backdropUrl: null,
    runtimeLabel: formatRuntimeLabel(film.runtimeMin),
    year: null,
    rating: null,
    genres: null,
    director: null,
    badges,
    synopsis: null,
  };
}

/**
 * Synopsis preview helper — used when enrichment exists.
 * @param {string | null | undefined} text
 * @param {number} [maxChars]
 */
export function truncateSynopsis(text, maxChars = 160) {
  if (typeof text !== 'string' || !text.trim()) {
    return { preview: null, full: null, needsMore: false };
  }
  const full = text.trim();
  if (full.length <= maxChars) {
    return { preview: full, full, needsMore: false };
  }
  const cut = full.slice(0, maxChars).replace(/\s+\S*$/, '');
  return {
    preview: `${cut}…`,
    full,
    needsMore: true,
  };
}

/**
 * Attach newly-added badge when applicable.
 * @param {object | null} homeData
 * @param {object} hero
 * @param {object | null} film
 */
export function attachHeroBadges(homeData, hero, film) {
  if (!hero || !film) return hero;
  const badges = [...(hero.badges ?? [])];
  const newly = (Array.isArray(homeData?.newlyAdded) ? homeData.newlyAdded : []).some(
    (e) => e.filmKey === film.filmKey,
  );
  if (newly) {
    badges.push({ id: 'newly', label: 'NEWLY ADDED', tone: 'neutral' });
  }
  const special = listFilmOpportunities(homeData, film.filmKey).some(
    (o) => o.isSpecialScreening,
  );
  if (special) {
    badges.push({ id: 'special', label: 'SPECIAL', tone: 'neutral' });
  }
  return { ...hero, badges: badges.slice(0, 4) };
}

/**
 * Back label for contextual header.
 * @param {string} originPrimary
 * @param {object | null} returnSurface
 */
export function resolveFilmDetailBackLabel(originPrimary, returnSurface) {
  if (returnSurface?.type === 'collection') {
    if (returnSurface.collectionId === 'search-results') return 'Search';
    if (returnSurface.collectionId === 'all-movies') return 'All Movies';
    if (returnSurface.collectionId === 'coming-soon') return 'Coming Soon';
    if (returnSurface.collectionId === 'special-events') return 'Special Events';
    return 'Explore';
  }
  if (returnSurface?.type === 'coming-soon-detail') return 'Coming Soon';
  if (returnSurface?.type === 'special-events-detail') return 'Special Events';
  if (returnSurface?.type === 'theater-detail') return 'Theater';
  if (returnSurface?.type === 'collection-detail') return 'Collection';
  if (originPrimary === 'home') return 'Home';
  if (originPrimary === 'planner') return 'Planner';
  if (originPrimary === 'explore') return 'Explore';
  if (originPrimary === 'profile') return 'Profile';
  return 'Back';
}

export { formatRuntimeLabel, formatLocalDateLabel };
