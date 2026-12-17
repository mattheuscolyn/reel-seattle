import { getSavedFilms, savedFilmRefsEqual } from '../stores/savedFilmsStore.js';
import { getSeenFilms } from '../stores/seenFilmsStore.js';
import { getNotInterestedFilms } from '../stores/notInterestedFilmsStore.js';
import { filmRefFromHomeFilm } from '../save/filmRefFromFilm.js';

export const MOVIE_STATUS_OPTIONS = Object.freeze([
  { id: '', label: 'Browse' },
  { id: 'saved', label: 'Saved', empty: 'None of your saved movies have upcoming showtimes.' },
  { id: 'seen', label: 'Seen', empty: 'None of the movies you’ve marked as seen have upcoming showtimes.' },
  { id: 'not-interested', label: 'Not interested', empty: 'None of the movies you’ve marked as not interested have upcoming showtimes.' },
]);

export function normalizeMovieStatus(value) {
  return MOVIE_STATUS_OPTIONS.some(({ id }) => id === value) ? value : '';
}

export function filterMoviesByStatus(rows, status, storage) {
  const items = status === 'saved' ? getSavedFilms(storage)
    : status === 'seen' ? getSeenFilms(storage)
    : status === 'not-interested' ? getNotInterestedFilms(storage)
    : null;
  if (!items) return rows;
  return rows.filter((row) => {
    const ref = filmRefFromHomeFilm(row);
    if (!ref) return false;
    const groupRef = { ...ref, aliasKeys: row.memberFilmKeys };
    return items.some((item) => savedFilmRefsEqual(item.filmRef, groupRef));
  });
}
