import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  sortTheatersByFavoriteAndDistance,
  theaterDistanceFrom98122,
} from '../../v2/theaters/theaterListOrder.js';

const registry = JSON.parse(readFileSync(new URL('../../public/data/theaters.json', import.meta.url)));

test('all enabled theaters have a known distance and the closest ones come first', () => {
  const enabled = registry.theaters.filter((theater) => theater.enabled !== false);
  const ordered = sortTheatersByFavoriteAndDistance(enabled, new Set());
  const distances = ordered.map(({ id }) => theaterDistanceFrom98122(id));
  assert.ok(distances.every(Number.isFinite));
  assert.deepEqual(distances, [...distances].sort((a, b) => a - b));
  assert.deepEqual(ordered.slice(0, 3).map(({ id }) => id), [
    'central-cinema', 'northwest-film-forum', 'the-egyptian',
  ]);
});

test('favorites sort ahead of nearby non-favorites and still sort by distance', () => {
  const ids = ['amc-alderwood-mall-16', 'central-cinema', 'amc-pacific-place-11', 'the-egyptian'];
  const rows = ids.map((id) => ({ id }));
  const favorites = new Set(['amc-alderwood-mall-16', 'amc-pacific-place-11']);
  assert.deepEqual(sortTheatersByFavoriteAndDistance(rows, favorites).map(({ id }) => id),
    ['amc-pacific-place-11', 'amc-alderwood-mall-16', 'central-cinema', 'the-egyptian']);
  assert.deepEqual(rows.map(({ id }) => id), ids);
});

test('uses valid registry coordinates, with unknown distances last within their own tier', () => {
  const rows = ['unknown-one', 'unknown-two', 'central-cinema', 'new-venue'].map((id) => ({ id }));
  const records = { 'new-venue': { latitude: 47.609503, longitude: -122.295593 } };
  assert.deepEqual(sortTheatersByFavoriteAndDistance(rows, new Set(), records).map(({ id }) => id),
    ['new-venue', 'central-cinema', 'unknown-one', 'unknown-two']);
  assert.deepEqual(sortTheatersByFavoriteAndDistance(rows, new Set(['unknown-two']), records).map(({ id }) => id),
    ['unknown-two', 'new-venue', 'central-cinema', 'unknown-one']);
  assert.equal(theaterDistanceFrom98122('unknown-one', { latitude: 91, longitude: 0 }), Infinity);
});
