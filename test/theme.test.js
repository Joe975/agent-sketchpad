import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTheme } from '../web/src/theme.js';

test('theme defaults to dark unless light was chosen', () => {
  assert.equal(resolveTheme(null), 'dark');
  assert.equal(resolveTheme('dark'), 'dark');
  assert.equal(resolveTheme('garbage'), 'dark');
  assert.equal(resolveTheme('light'), 'light');
});
