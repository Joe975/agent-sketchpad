import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileContains } from '../server/check-in-watch.js';

test('a big watched log is scanned in bounded chunks and still finds a marker across chunk edges', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-watch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'agent.jsonl');
  const marker = '"type":"result"';
  const chunkBytes = 4096;
  // Put the marker across the edge between the 3rd and 4th chunk read.
  const before = 'x'.repeat(chunkBytes * 3 - 5);
  fs.writeFileSync(file, before + marker + 'y'.repeat(chunkBytes * 2));
  const size = fs.statSync(file).size;
  const state = { offset: 0 };
  const opts = { chunkBytes, maxBytes: chunkBytes * 2 };
  assert.equal(fileContains(file, marker, size, state, opts), false, 'stops at its per-poll budget');
  assert.ok(state.offset <= chunkBytes * 2);
  assert.equal(fileContains(file, marker, size, state, opts), true, 'the next poll carries on and finds it');

  const quiet = { offset: 0 };
  fs.writeFileSync(file, 'z'.repeat(chunkBytes * 5));
  for (let i = 0; i < 5; i++) assert.equal(fileContains(file, marker, chunkBytes * 5, quiet, opts), false);
  assert.equal(quiet.offset, chunkBytes * 5, 'reaches the end without looping forever');
});
