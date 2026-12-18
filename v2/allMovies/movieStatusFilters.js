import { getSavedFilms, savedFilmRefsEqual } from '../stores/savedFilmsStore.js';
import { getSeenFilms } from '../stores/seenFilmsStore.js';
import { getNotInterestedFilms } from '../stores/notInterestedFilmsStore.js';
import { filmRefFromHomeFilm } from '../save/filmRefFromFilm.js';

export const MOVIE_STATUS_OPTIONS = Object.freeze([
  { id: 'hideSeen', label: 'Hide seen' },
  { id: 'hideNotInterested', label: 'Hide not interested' },
  { id: 'savedOnly', label: 'Saved only' },
]);

export const CLEAR_MOVIE_STATUS_FILTERS = Object.freeze(
  Object.fromEntries(MOVIE_STATUS_OPTIONS.map(({ id }) => [id, false])),
);

export function normalizeMovieStatusFilters(ui) {
  return Object.fromEntries(
    MOVIE_STATUS_OPTIONS.filter(({ id }) => ui?.[id] === true).map(({ id }) => [id, true]),
  );
}

export function filterMoviesByStatus(rows, ui, storage) {
  if (!ui.hideSeen && !ui.hideNotInterested && !ui.savedOnly) return rows;
  const seen = ui.hideSeen ? getSeenFilms(storage) : [];
  const notInterested = ui.hideNotInterested ? getNotInterestedFilms(storage) : [];
  const saved = ui.savedOnly ? getSavedFilms(storage) : [];
  return rows.filter((row) => {
    const ref = filmRefFromHomeFilm(row);
    if (!ref) return !ui.savedOnly;
    const groupRef = { ...ref, aliasKeys: row.memberFilmKeys };
    const includes = (items) => items.some((item) => savedFilmRefsEqual(item.filmRef, groupRef));
    return (!ui.savedOnly || includes(saved)) && !includes(seen) && !includes(notInterested);
  });
}
