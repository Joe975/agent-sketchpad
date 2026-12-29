import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampSheetHeight, clampSheetWidth, dockTarget } from '../web/src/sheet-layout.js';

test('sheet height stays between a usable minimum and almost the full container', () => {
  assert.equal(clampSheetHeight(50, 800), 208);
  assert.equal(clampSheetHeight(400, 800), 400);
  assert.equal(clampSheetHeight(900, 800), 768);
  assert.equal(clampSheetHeight(10, 150), 144);
});

test('a side panel can grow until only a strip of sketch is left', () => {
  assert.equal(clampSheetWidth(50, 1280), 300);
  assert.equal(clampSheetWidth(700, 1280), 700);
  assert.equal(clampSheetWidth(1270, 1280), 1040);
});

test('dragging the grip to an edge docks there', () => {
  const at = (over) => dockTarget({ dock: 'bottom', x: 640, y: 300, dx: 0, dy: 0, width: 1280, height: 700, ...over });
  assert.equal(at({ x: 40, dx: -600 }), 'left');
  assert.equal(at({ x: 1240, dx: 600 }), 'right');
  assert.equal(at({ x: 300, dx: -340 }), null, 'not at the edge yet');
  assert.equal(at({ x: 40, dx: -10, dy: -200 }), null, 'resizing from near the edge');
  assert.equal(at({ y: 680, dy: 300 }), null, 'already at the bottom');
  assert.equal(at({ dock: 'right', x: 40, dx: -1100 }), 'left');
  assert.equal(at({ dock: 'right', x: 1240, dx: 100 }), null);
  assert.equal(at({ dock: 'right', x: 1000, y: 650, dy: 600 }), 'bottom');
  assert.equal(at({ x: 10, dx: -380, width: 800 }), null, 'too narrow for a side panel');
});
