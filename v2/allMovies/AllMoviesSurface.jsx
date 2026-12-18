/**
 * Explore → All Movies. Compact film browse of booked future Seattle screenings.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconChevron, IconClose, IconSearch } from '../icons.jsx';
import TmdbAttribution from '../enrichment/TmdbAttribution.jsx';
import { MAX_SURFACE_HYDRATION_IDS } from '../enrichment/hydrateShelfFilmEnrichment.js';
import { TheaterVenueImage } from '../theaters/TheaterVenueImage.jsx';
import { useBodyScrollLock } from '../homeShelfDetail/useBodyScrollLock.js';
import {
  LIST_RESTORE_ATTR,
  restoreListPosition,
} from '../navigation/listPositionRestore.js';
import {
  ALL_MOVIES_PAGE_TAGLINE,
  ALL_MOVIES_PAGE_TITLE,
  ALL_MOVIES_SORT_OPTIONS,
  DEFAULT_ALL_MOVIES_UI,
  collectAllMoviesCanonicalFilmIds,
  composeAllMoviesPresentation,
  normalizeAllMoviesUi,
} from './composeAllMoviesPresentation.js';
import { readAllMoviesPresentation } from './allMoviesPresentationCache.js';
import { CLEAR_MOVIE_STATUS_FILTERS, MOVIE_STATUS_OPTIONS } from './movieStatusFilters.js';
import './movieStatusFilters.css';
import { useDiscoveryVisibility } from '../visibility/useDiscoveryVisibility.js';
import {
  useDestinationReveal,
  useProgressiveCount,
} from '../navigation/useDestinationReveal.js';
import { pacificSortableDateTime } from '../showtimes/showtimeEligibility.js';
import { isActionableScreening } from '../showtimes/canonicalScreening.js';
import { formatCompactDateLabel } from '../explore/exploreCatalog.js';
import { formatDisplayClock } from '../stores/scheduleSettingsStore.js';
import {
  countMovieScreeningFilters,
  listMovieTheaters,
  MOVIE_THEATER_GROUPS,
  movieScreeningFilterError,
} from './movieScreeningFilters.js';

function visibleMovieSections(sections, count) {
  let remaining = count;
  const visible = [];
  for (const section of sections) {
    if (remaining <= 0) break;
    const films = section.films.slice(0, remaining);
    remaining -= films.length;
    if (films.length > 0) visible.push({ ...section, films });
  }
  return visible;
}

/**
 * @param {{
 *   row: object,
 *   onOpen: (row: object) => void,
 * }} props
 */
function AllMoviesRow({ row, onOpen }) {
  return (
    <button
      type="button"
      className={
        row.posterUrl ? 'v2-am-row v2-am-row-has-poster' : 'v2-am-row v2-am-row-text'
      }
      aria-label={[row.title, row.metaLine, row.theaterBadge?.label]
        .filter(Boolean)
        .join('. ')}
      data-all-movies-group={row.groupId}
      data-film-id={row.filmId ?? ''}
      data-film-key={row.filmKey ?? ''}
      {...{ [LIST_RESTORE_ATTR]: row.groupId }}
      onClick={() => onOpen(row)}
    >
      <span className="v2-am-row-poster" aria-hidden="true">
        <TheaterVenueImage src={row.posterUrl} alt="" loading="lazy" />
      </span>
      <span className="v2-am-row-copy">
        <span className="v2-am-row-title">{row.title}</span>
        {row.metaLine ? (
          <span className="v2-am-row-meta">{row.metaLine}</span>
        ) : null}
        {row.theaterBadge ? (
          <span className={`v2-am-badge is-${row.theaterBadge.type}`}>
            {row.theaterBadge.label}
          </span>
        ) : null}
      </span>
      <span className="v2-am-row-chevron" aria-hidden="true">
        <IconChevron />
      </span>
    </button>
  );
}

function MovieFilterDialog({ id, ui, theaters, genres, previewCount, onChange, onClear, onApply, onClose }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const filters = ui.screeningFilters ?? {};
  const [custom, setCustom] = useState(Boolean(filters.from || filters.through));
  const dateMode = custom ? 'custom' : ui.availability === 'this-week' ? 'this-week' : filters.dateMode === 'today' ? 'today' : 'all';
  const error = movieScreeningFilterError(filters);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const patch = (patchFilters) => onChange({ screeningFilters: { ...filters, ...patchFilters } });
  const toggle = (items, key) => items.includes(key) ? items.filter((item) => item !== key) : [...items, key];
  const pickDate = (id) => {
    setCustom(id === 'custom');
    onChange({
      availability: id === 'this-week' ? 'this-week' : 'all',
      screeningFilters: { ...filters, dateMode: id === 'today' ? 'today' : 'any', from: '', through: '' },
    });
  };

  return (
    <dialog ref={dialogRef} id={id} aria-labelledby={titleId} className="v2-am-filter-dialog"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      } }}>
      <div className="v2-am-filter-body">
        <header className="v2-am-genre-sheet-head">
          <h2 id={titleId}>Filters</h2>
          <button type="button" className="v2-am-genre-sheet-close" onClick={onClose}>Close</button>
        </header>
        <fieldset>
          <legend>Movie status</legend>
          <div className="v2-am-filter-presets v2-am-status-presets">
            {MOVIE_STATUS_OPTIONS.map(({ id: status, label }) => (
              <button type="button" key={status} aria-pressed={ui[status] === true}
                onClick={() => onChange({ [status]: !ui[status] })}>{label}</button>
            ))}
          </div>
          <p className="v2-am-filter-hint">Hide movies you’ve marked, or narrow the list to saved movies. You can combine these filters.</p>
        </fieldset>
        <fieldset>
          <legend>Dates</legend>
          <div className="v2-am-filter-presets">
            {[
              { id: 'all', label: 'Any date' },
              { id: 'today', label: 'Today' },
              { id: 'this-week', label: 'This Week' },
              { id: 'custom', label: 'Custom' },
            ]              .map((option) => (
                <button type="button" key={option.id} aria-pressed={dateMode === option.id}
                  onClick={() => pickDate(option.id)}>{option.label}</button>
              ))}
          </div>
          {custom ? (
            <div className="v2-am-filter-fields">
              <label>From<input type="date" value={filters.from ?? ''} onChange={(e) => patch({ from: e.target.value })} /></label>
              <label>Through<input type="date" value={filters.through ?? ''} onChange={(e) => patch({ through: e.target.value })} /></label>
            </div>
          ) : null}
        </fieldset>
        <fieldset>
          <legend>Time window</legend>
          <div className="v2-am-filter-fields">
            <label>Earliest start<input type="time" value={filters.earliest ?? ''} onChange={(e) => patch({ earliest: e.target.value })} /></label>
            <label>Latest end<input type="time" value={filters.latest ?? ''} onChange={(e) => patch({ latest: e.target.value })} /></label>
          </div>
          <p className="v2-am-filter-hint">Seattle time. End times are estimated from the listed start and runtime, before any trailers. Screenings without a known runtime are skipped when you set an end time.</p>
        </fieldset>
        <fieldset>
          <legend>Theaters</legend>
          {MOVIE_THEATER_GROUPS.map(({ id, label }) => {
            const options = theaters.filter((option) => option.group === id);
            if (!options.length) return null;
            const selected = options.filter((option) => filters.theaterIds?.includes(option.id)).length;
            return (
              <details className="v2-am-filter-group" key={id}>
                <summary>{label}<span>{selected ? `${selected} selected` : `${options.length} locations`}</span></summary>
                {options.map((option) => (
                  <label className="v2-am-genre-option" key={option.id}>
                    <input type="checkbox" checked={filters.theaterIds?.includes(option.id) ?? false}
                      onChange={() => patch({ theaterIds: toggle(filters.theaterIds ?? [], option.id) })} />
                    <span>{option.name}</span>
                  </label>
                ))}
              </details>
            );
          })}
          {!theaters.length ? <p className="v2-am-filter-hint">No theater options are available.</p> : null}
        </fieldset>
        <details className="v2-am-filter-group">
          <summary>Genres<span>{ui.genreKeys.length ? `${ui.genreKeys.length} selected` : 'All genres'}</span></summary>
          {genres.map((option) => (
            <label className="v2-am-genre-option" key={option.key}>
              <input type="checkbox" checked={ui.genreKeys.includes(option.key)}
                onChange={() => onChange({ genreKeys: toggle(ui.genreKeys, option.key) })} />
              <span>{option.label}</span>
            </label>
          ))}
          {!genres.length ? <p className="v2-am-filter-hint">No genre options are available.</p> : null}
        </details>
      </div>
      <footer className="v2-am-genre-sheet-actions">
        {error ? <p role="alert" className="v2-am-filter-error">{error}</p> : null}
        <button type="button" onClick={() => { setCustom(false); onClear(); }}>Clear all</button>
        <button type="button" disabled={Boolean(error)} className="v2-am-genre-sheet-apply" onClick={onApply}>
          Show {previewCount} {previewCount === 1 ? 'movie' : 'movies'}
        </button>
      </footer>
    </dialog>
  );
}

/**
 * @param {{
 *   homeData?: object | null,
 *   loadStatus?: string,
 *   enrichmentIndex?: object | null,
 *   timeFormatId?: string,
 *   ui?: {
 *     query?: string,
 *     availability?: string,
 *     sort?: string,
 *     genreKeys?: string[],
 *   },
 *   listRestore?: object | null,
 *   onUiChange?: (ui: {
 *     query: string,
 *     availability: string,
 *     sort: string,
 *     genreKeys: string[],
 *   }) => void,
 *   onHydrateFilmIds?: (ids: string[]) => void | Promise<unknown>,
 *   onListRestoreConsumed?: () => void,
 *   onOpenFilmDetail?: (payload: {
 *     filmKey: string,
 *     filmId?: string | null,
 *     opportunityKey?: string | null,
 *   }) => void,
 * }} props
 */
export default function AllMoviesSurface({
  homeData = null,
  loadStatus = 'ready',
  enrichmentIndex = null,
  timeFormatId = '12h',
  ui = DEFAULT_ALL_MOVIES_UI,
  listRestore = null,
  onUiChange,
  onHydrateFilmIds,
  onListRestoreConsumed,
  onOpenFilmDetail,
}) {
  const searchId = useId();
  const sortMenuId = useId();
  const filterId = useId();
  const normalized = useMemo(() => normalizeAllMoviesUi(ui), [ui]);
  const { storage, preferences, revision } = useDiscoveryVisibility();
  const [sortOpen, setSortOpen] = useState(false);
  const [draftFilters, setDraftFilters] = useState(null);
  const [draftQuery, setDraftQuery] = useState(normalized.query);

  const genreKeySig = normalized.genreKeys.join('\0');
  const screeningFilterSig = JSON.stringify(normalized.screeningFilters ?? null);
  const activeStatusFilters = MOVIE_STATUS_OPTIONS.filter(({ id }) => normalized[id]);
  const statusFilterSig = activeStatusFilters.map(({ id }) => id).join(',');
  const filtersOpen = draftFilters !== null;
  const filterTrigger = useRef(null);
  const contentRevealed = useDestinationReveal('all-movies');
  const presentation = useMemo(() => {
    if (!contentRevealed) return null;
    const build = () => composeAllMoviesPresentation(homeData, {
      ...normalized, loadStatus, enrichmentIndex, timeFormatId, storage, visibilityPreferences: preferences,
    });
    // Personal statuses can change in Film Detail while this surface is unmounted.
    if (statusFilterSig) return build();
    return readAllMoviesPresentation(
      {
        homeData,
        enrichmentIndex: enrichmentIndex ?? null,
        loadStatus,
        query: normalized.query,
        availability: normalized.availability,
        sort: normalized.sort,
        genreKeySig,
        screeningFilterSig,
        timeFormatId: timeFormatId ?? '',
        revision,
        hideNotInterested: preferences.hideNotInterested === true,
        hideSeen: preferences.hideSeen === true,
        nowMinute: pacificSortableDateTime(),
      },
      build,
    );
  }, [
    contentRevealed,
    homeData,
    loadStatus,
    normalized,
    genreKeySig,
    screeningFilterSig,
    statusFilterSig,
    enrichmentIndex,
    timeFormatId,
    storage,
    preferences,
    revision,
  ]);
  const movieTotal = presentation
    ? presentation.sections.reduce(
        (sum, section) => sum + section.films.length,
        0,
      )
    : 0;
  const shownMovieCount = useProgressiveCount(movieTotal, {
    initial: 18,
    step: 48,
    resetKey: `${normalized.query}\0${normalized.availability}\0${normalized.sort}\0${genreKeySig}\0${screeningFilterSig}\0${statusFilterSig}`,
    revealAll: listRestore != null,
  });
  const shownSections = presentation
    ? visibleMovieSections(
        normalized.sort === 'az' || normalized.availability !== 'all' || normalized.screeningFilters
          ? [{ id: 'results', label: 'Matching movies', films: presentation.films }]
          : presentation.sections,
        shownMovieCount,
      )
    : [];

  useBodyScrollLock(sortOpen || filtersOpen);

  useEffect(() => {
    setDraftQuery(normalized.query);
  }, [normalized.query]);

  useEffect(() => {
    if (typeof onHydrateFilmIds !== 'function') return;
    const ids = collectAllMoviesCanonicalFilmIds(presentation).slice(
      0,
      MAX_SURFACE_HYDRATION_IDS,
    );
    if (ids.length === 0) return;
    void onHydrateFilmIds(ids);
  }, [presentation, onHydrateFilmIds]);

  useEffect(() => {
    if (!listRestore || !presentation) return undefined;
    const frame = requestAnimationFrame(() => {
      restoreListPosition(listRestore, { itemAttr: LIST_RESTORE_ATTR });
      onListRestoreConsumed?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [listRestore, onListRestoreConsumed, presentation]);

  const commitUi = (patch) => {
    onUiChange?.(
      normalizeAllMoviesUi({
        ...normalized,
        ...patch,
      }),
    );
  };

  const commitSearch = (value) => {
    commitUi({ query: value });
  };

  const sortOption =
    ALL_MOVIES_SORT_OPTIONS.find((option) => option.id === normalized.sort) ??
    ALL_MOVIES_SORT_OPTIONS[0];

  const handleEmptyAction = (actionId) => {
    if (actionId === 'clear-search') commitUi({ query: '' });
    if (actionId === 'clear-status') commitUi(CLEAR_MOVIE_STATUS_FILTERS);
    if (actionId === 'clear-genres') commitUi({ genreKeys: [] });
    if (actionId === 'show-later') commitUi({ availability: 'later' });
    if (actionId === 'show-all') commitUi({ availability: 'all' });
    if (actionId === 'clear-filters') commitUi(clearFilters);
  };

  const clearFilters = { availability: 'all', genreKeys: [], screeningFilters: undefined, ...CLEAR_MOVIE_STATUS_FILTERS };
  const openFilters = () => { setSortOpen(false); setDraftFilters(normalized); };
  const closeFilters = () => { setDraftFilters(null); requestAnimationFrame(() => filterTrigger.current?.focus()); };
  const theaters = useMemo(() => filtersOpen
    ? listMovieTheaters(homeData?.opportunities?.filter((row) => isActionableScreening(row)), homeData?.theatersById)
    : [], [filtersOpen, homeData]);
  const draftPreview = useMemo(() => draftFilters
    ? composeAllMoviesPresentation(homeData, {
        ...draftFilters, loadStatus, enrichmentIndex, timeFormatId, storage, visibilityPreferences: preferences,
      })
    : null, [draftFilters, homeData, loadStatus, enrichmentIndex, timeFormatId, storage, preferences, revision]);
  const f = normalized.screeningFilters ?? {};
  const patchScreenings = (patch) => commitUi({ screeningFilters: { ...f, ...patch } });
  const filterCount = countMovieScreeningFilters(f) + Number(normalized.availability !== 'all') + Number(normalized.genreKeys.length > 0) + activeStatusFilters.length;
  const dates = f.from && f.through
    ? `${formatCompactDateLabel(f.from)} – ${formatCompactDateLabel(f.through)}`
    : f.from ? `From ${formatCompactDateLabel(f.from)}` : f.through ? `Through ${formatCompactDateLabel(f.through)}` : null;
  const chips = [
    ...activeStatusFilters.map(({ id, label }) => [label, () => commitUi({ [id]: false })]),
    normalized.availability !== 'all' ? [normalized.availability === 'this-week' ? 'This Week' : 'Later', () => commitUi({ availability: 'all' })] : null,
    f.dateMode === 'today' || dates ? [dates ?? 'Today', () => patchScreenings({ dateMode: 'any', from: '', through: '' })] : null,
    f.earliest ? [`Starts after ${formatDisplayClock(f.earliest, timeFormatId)}`, () => patchScreenings({ earliest: '' })] : null,
    f.latest ? [`Ends by ${formatDisplayClock(f.latest, timeFormatId)}`, () => patchScreenings({ latest: '' })] : null,
    f.theaterIds?.length ? [`${f.theaterIds.length} ${f.theaterIds.length === 1 ? 'theater' : 'theaters'}`, () => patchScreenings({ theaterIds: [] })] : null,
    normalized.genreKeys.length ? [`${normalized.genreKeys.length} ${normalized.genreKeys.length === 1 ? 'genre' : 'genres'}`, () => commitUi({ genreKeys: [] })] : null,
  ].filter(Boolean);

  return (
    <section
      className="v2-am-page"
      aria-labelledby="v2-am-page-title"
      data-all-movies-surface="list"
      data-destination-phase={contentRevealed ? 'content' : 'shell'}
      data-all-movies-content={contentRevealed ? 'ready' : 'preparing'}
      data-all-movies-state={presentation?.state ?? 'preparing'}
      aria-busy={contentRevealed ? undefined : 'true'}
    >
      <header className="v2-am-page-header">
        <h1 id="v2-am-page-title" className="v2-am-page-title">
          {ALL_MOVIES_PAGE_TITLE}
        </h1>
        <p className="v2-am-page-tagline">{ALL_MOVIES_PAGE_TAGLINE}</p>
      </header>

      <div className="v2-am-toolbar">
      <div className="v2-am-search">
        <label className="v2-visually-hidden" htmlFor={searchId}>
          Search All Movies
        </label>
        <span className="v2-am-search-icon" aria-hidden="true">
          <IconSearch width={16} height={16} />
        </span>
        <input
          id={searchId}
          className="v2-am-search-input"
          type="search"
          value={draftQuery}
          placeholder="Search titles"
          autoComplete="off"
          enterKeyHint="search"
          onChange={(event) => {
            const next = event.target.value;
            setDraftQuery(next);
            commitSearch(next);
          }}
        />
        {draftQuery ? (
          <button
            type="button"
            className="v2-am-search-clear"
            aria-label="Clear search"
            onClick={() => {
              setDraftQuery('');
              commitUi({ query: '' });
            }}
          >
            <IconClose />
          </button>
        ) : null}
      </div>

        <button ref={filterTrigger} type="button" className="v2-am-genre-btn v2-am-filter-trigger"
          aria-haspopup="dialog" aria-expanded={filtersOpen} aria-controls={filtersOpen ? filterId : undefined}
          onClick={openFilters}>Filters{filterCount ? ` · ${filterCount}` : ''}</button>
      </div>
      {chips.length ? (
        <div className="v2-am-filter-chips" aria-label="Active filters">
          {chips.map(([label, clear]) => (
            <button type="button" key={label} onClick={clear} aria-label={`Remove ${label} filter`}>
              {label} <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="v2-am-page-controls">
        {presentation?.countLabel ? (
          <p className="v2-am-page-count" aria-live="polite">{presentation.countLabel}</p>
        ) : (
          <p className="v2-am-page-count">
            {contentRevealed ? (
              '\u00a0'
            ) : (
              <span className="v2-visually-hidden">Preparing movies</span>
            )}
          </p>
        )}
        <div className="v2-am-sort">
          <button
            type="button"
            className="v2-am-sort-btn"
            aria-label={`Sort: ${sortOption.label}`}
            aria-expanded={sortOpen}
            aria-controls={sortMenuId}
            aria-haspopup="listbox"
            onClick={() => {
              setSortOpen((open) => !open);
            }}
          >
            {sortOption.label}
            <span aria-hidden="true"> ▾</span>
          </button>
          {sortOpen ? (
            <ul
              id={sortMenuId}
              className="v2-am-sort-menu"
              role="listbox"
              aria-label="Sort All Movies"
            >
              {ALL_MOVIES_SORT_OPTIONS.map((option) => (
                <li key={option.id} role="none">
                  <button
                    type="button"
                    role="option"
                    aria-selected={option.id === normalized.sort}
                    className={
                      option.id === normalized.sort
                        ? 'v2-am-sort-option is-selected'
                        : 'v2-am-sort-option'
                    }
                    onClick={() => {
                      commitUi({ sort: option.id });
                      setSortOpen(false);
                    }}
                  >
                    {option.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      {!contentRevealed ? null : presentation.emptyMessage &&
        presentation.sections.length === 0 ? (
        <div className="v2-am-empty" role="status">
          <p className="v2-am-empty-body">{presentation.emptyMessage}</p>
          {presentation.emptyAction ? (
            <button
              type="button"
              className="v2-am-empty-action"
              onClick={() => handleEmptyAction(presentation.emptyAction.id)}
            >
              {presentation.emptyAction.label}
            </button>
          ) : null}
        </div>
      ) : (
        shownSections.map((section) => (
          <section
            key={section.id}
            className="v2-am-section"
            data-all-movies-section={section.id}
            aria-labelledby={`v2-am-section-${section.id}`}
          >
            <h2
              id={`v2-am-section-${section.id}`}
              className={section.id === 'results' ? 'v2-visually-hidden' : 'v2-am-section-heading'}
            >
              {section.label}
            </h2>
            <ul className="v2-am-list" role="list">
              {section.films.map((row) => (
                <li key={row.groupId}>
                  <AllMoviesRow
                    row={row}
                    onOpen={(item) =>
                      onOpenFilmDetail?.({
                        filmKey: item.filmKey,
                        filmId: item.filmId ?? null,
                        opportunityKey: item.opportunityKey,
                        groupId: item.groupId,
                      })
                    }
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      <TmdbAttribution compact />

      {filtersOpen ? (
        <MovieFilterDialog id={filterId} ui={draftFilters} theaters={theaters}
          genres={draftPreview?.genreInventory ?? []} previewCount={draftPreview?.visibleCount ?? 0}
          onChange={(patch) => setDraftFilters((previous) => normalizeAllMoviesUi({ ...previous, ...patch }))}
          onClear={() => setDraftFilters((previous) => normalizeAllMoviesUi({ ...previous, ...clearFilters }))}
          onApply={() => { commitUi({ ...CLEAR_MOVIE_STATUS_FILTERS, ...draftFilters, screeningFilters: draftFilters.screeningFilters }); closeFilters(); }}
          onClose={closeFilters} />
      ) : null}
    </section>
  );
}
