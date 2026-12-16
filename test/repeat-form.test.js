import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultUntil, intervalLabel, repeatStatus, toLocalInput } from '../web/src/repeat-form.js';

test('the repeat form defaults to four hours ahead on a quarter hour', () => {
  assert.equal(defaultUntil(new Date(2026, 11, 12, 10, 47, 30)), '2026-12-12T15:00');
  assert.equal(defaultUntil(new Date(2026, 11, 12, 22, 0)), '2026-12-13T02:00');
  assert.equal(toLocalInput(new Date(2026, 0, 5, 7, 3)), '2026-01-05T07:03');
  assert.equal(intervalLabel(30), '30 min');
  assert.equal(intervalLabel(120), '2 h');
});

test('repeat status says where the repeat is up to', () => {
  const now = new Date(2026, 11, 12, 10, 0).getTime();
  const base = { everyMinutes: 30, until: now + 3 * 3_600_000, sessionIds: ['a'] };
  assert.match(repeatStatus({ ...base, nextAt: now + 1_800_000 }, now), /^Every 30 min until .* · 1 run · next run .* or later$/);
  assert.match(repeatStatus({ ...base, nextAt: now - 1 }, now), /next run when the last one finishes$/);
  assert.match(repeatStatus({ ...base, nextAt: base.until + 1 }, now), /no more runs$/);
  assert.equal(repeatStatus({ ...base, sessionIds: ['a', 'b'], endedAt: now, endReason: 'done' }, now), 'Ended after 2 runs: the agent marked it done');
});
