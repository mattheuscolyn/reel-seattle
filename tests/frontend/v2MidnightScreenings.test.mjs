import test from 'node:test';
import assert from 'node:assert/strict';
import { composeTheaterDetailPresentation } from '../../v2/theaters/composeTheaterDetailPresentation.js';
import { composeFilmShowtimesPresentation } from '../../v2/showtimes/composeFilmShowtimesPresentation.js';
import { evaluateBrowseFilters } from '../../v2/showtimes/browseFilterEngine.js';
import { buildShowtimesForDate } from '../../v2/filmDetail/filmDetailModel.js';
import { seattleMovieNight, screeningBrowseDate } from '../../v2/showtimes/showtimeEligibility.js';

const friday = '2026-12-18';
const saturday = '2026-12-19';
const now = new Date('2026-12-18T12:00:00-08:00');
const afterMidnight = new Date('2026-12-19T00:15:00-08:00');
const theater = { id: 'venue', name: 'Test Cinema', enabled: true };
const row = (opportunityKey, localDate, localTime) => ({
  opportunityKey, filmKey: 'movie', theaterId: theater.id, theaterName: theater.name,
  localDate, localTime, sortableLocalDateTime: `${localDate}T${localTime}`, formatLabels: [],
  ticketUrl: 'https://example.com/tickets/' + opportunityKey,
});
const nightRows = [row('evening', friday, '23:30'), row('midnight', saturday, '00:00'), row('late', saturday, '00:30')];
const morning = row('morning', saturday, '09:00');
const home = {
  theatersById: { venue: theater },
  films: [{ filmKey: 'movie', title: 'Movie' }],
  opportunities: [...nightRows, morning],
};

test('midnight and pre-dawn use the previous night, including year rollover', () => {
  assert.equal(screeningBrowseDate(row('x', '2027-01-01', '03:59')), '2026-12-31');
  assert.equal(screeningBrowseDate(row('x', '2027-01-01', '04:00')), '2027-01-01');
  assert.equal(seattleMovieNight(afterMidnight), friday);
});

test('theater and film lists put midnight after evening and keep the real date and ticket', () => {
  const theaterDay = composeTheaterDetailPresentation(home, 'venue', null, { now }).todaysShowtimes;
  const filmDay = composeFilmShowtimesPresentation(home, 'movie', { now });
  assert.equal(theaterDay.selectedDate, friday);
  assert.equal(filmDay.selectedDate, friday);
  assert.deepEqual(theaterDay.filmGroups[0].times.map((t) => t.opportunityKey), ['evening','midnight','late']);
  const times = filmDay.theaterGroups[0].times;
  assert.deepEqual(times.map((t) => t.opportunityKey), ['evening','midnight','late']);
  assert.match(times[1].timeDisplay, /12:00 AM.*next day/i);
  assert.equal(times[1].localDate, saturday);
  assert.equal(times[1].ticketUrl, nightRows[1].ticketUrl);
  const preview = buildShowtimesForDate(home, 'movie', friday, null, { now });
  assert.deepEqual(preview.rows[0].times.map((t) => t.opportunityKey), ['evening','midnight','late']);
  assert.equal(preview.rows[0].times[1].localDate, saturday);
});

test('after midnight, browse drops elapsed shows but keeps the ongoing night; Late night includes it', () => {
  const included = evaluateBrowseFilters(home, { time: { preset: 'late' } }, { now: afterMidnight });
  assert.deepEqual(included.opportunities.map((o) => o.opportunityKey), ['late']);
  const dateGroup = included.filmGroups[0].dateGroups[0];
  assert.equal(dateGroup.localDate, friday);
  assert.equal(dateGroup.theaters[0].showtimes[0].localDate, saturday);
  const next = evaluateBrowseFilters(home, { dateSelection: { mode: 'tomorrow' } }, { now: afterMidnight });
  assert.deepEqual(next.opportunities.map((o) => o.opportunityKey), ['morning']);
});
