import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampSheetHeight } from '../web/src/sheet-height.js';

test('sheet height stays between a usable minimum and almost the full container', () => {
  assert.equal(clampSheetHeight(50, 800), 208);
  assert.equal(clampSheetHeight(400, 800), 400);
  assert.equal(clampSheetHeight(900, 800), 768);
  assert.equal(clampSheetHeight(10, 150), 144);
});
