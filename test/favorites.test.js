import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toggleFavorite, sortFavoritesFirst } from '../web/src/favorites.js';

test('favourites toggle and sort to the top without reordering the rest', () => {
  assert.deepEqual(toggleFavorite([], 'b'), ['b']);
  assert.deepEqual(toggleFavorite(['b'], 'b'), []);
  const projects = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  assert.deepEqual(sortFavoritesFirst(projects, ['d', 'b']).map((p) => p.id), ['b', 'd', 'a', 'c']);
});
