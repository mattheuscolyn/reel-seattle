import { parseLocalTimeMinutes } from '../showtimes/showtimeEligibility.js';

export const MOVIE_THEATER_GROUPS = [
  { id: 'amc', label: 'AMC' },
  { id: 'indie', label: 'Indie' },
  { id: 'other', label: 'Other' },
];

function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const d = new Date(value + 'T12:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === value ? value : '';
}

function timeValue(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : '';
}

export function normalizeMovieScreeningFilters(input) {
  const filters = {
    dateMode: input?.dateMode === 'today' ? 'today' : 'any',
    from: dateValue(input?.from),
    through: dateValue(input?.through),
    earliest: timeValue(input?.earliest),
    latest: timeValue(input?.latest),
    theaterIds: Array.isArray(input?.theaterIds)
      ? [...new Set(input.theaterIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))].sort()
      : [],
  };
  return countMovieScreeningFilters(filters) ? filters : undefined;
}

export function countMovieScreeningFilters(filters) {
  if (!filters) return 0;
  return Number(filters.dateMode === 'today' || Boolean(filters.from || filters.through))
    + Number(Boolean(filters.earliest)) + Number(Boolean(filters.latest))
    + Number(Boolean(filters.theaterIds?.length));
}

export function movieScreeningFilterError(f) {
  if (f?.from && f.through && f.from > f.through) return 'The end date must be on or after the start date.';
  if (f?.earliest && f.latest && f.latest !== '00:00' && f.latest <= f.earliest) return 'Latest end must be after earliest start.';
  return '';
}

export function movieTheaterGroup(opportunity, theatersById) {
  const theater = theatersById?.[opportunity.theaterId];
  const id = String(opportunity.theaterId ?? '').toLowerCase();
  const source = String(theater?.source ?? opportunity.source ?? '').toLowerCase();
  const type = String(theater?.type ?? '').toLowerCase();
  if (source === 'amc' || id.startsWith('amc-')) return 'amc';
  if (type === 'indie' || type === 'rep') return 'indie';
  return 'other';
}

export function movieTheaterBadge(opportunities, theatersById) {
  const groups = new Set(opportunities.map((row) => movieTheaterGroup(row, theatersById)));
  if (groups.has('amc') && groups.has('indie')) return { label: 'AMC + Indie', type: 'both' };
  if (groups.has('amc')) return { label: 'AMC', type: 'amc' };
  if (groups.has('indie')) return { label: 'Indie', type: 'indie' };
  return { label: 'Other theaters', type: 'other' };
}

export function listMovieTheaters(opportunities, theatersById) {
  const byId = new Map();
  for (const row of opportunities ?? []) {
    if (!row.theaterId || byId.has(row.theaterId)) continue;
    byId.set(row.theaterId, {
      id: row.theaterId,
      name: theatersById?.[row.theaterId]?.name || row.theaterName || row.theaterId,
      group: movieTheaterGroup(row, theatersById),
    });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

export function matchMovieScreenings(opportunities, filters, { todayIso, weekEndIso, availability, runtimeFor }) {
  const theaterIds = new Set(filters?.theaterIds ?? []);
  const earliest = parseLocalTimeMinutes(filters?.earliest);
  const latest = filters?.latest === '00:00' ? 24 * 60 : parseLocalTimeMinutes(filters?.latest);
  return opportunities.filter((row) => {
    if (availability === 'this-week' && row.localDate > weekEndIso) return false;
    if (filters?.dateMode === 'today' && row.localDate !== todayIso) return false;
    if (filters?.from && row.localDate < filters.from) return false;
    if (filters?.through && row.localDate > filters.through) return false;
    if (theaterIds.size && !theaterIds.has(row.theaterId)) return false;
    if (earliest == null && latest == null) return true;
    const start = parseLocalTimeMinutes(row.localTime);
    if (start == null || (earliest != null && start < earliest)) return false;
    if (latest == null) return true;
    const runtime = runtimeFor(row);
    return Number.isFinite(runtime) && runtime > 0 && start + runtime <= latest;
  });
}
