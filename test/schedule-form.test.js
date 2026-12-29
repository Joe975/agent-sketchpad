import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTiming, scheduleStatus, timingFrom, timingReady, whenFrom } from '../web/src/schedule-form.js';

const NOW = new Date(2026, 11, 28, 20, 0);
const now = NOW.getTime();

test('the schedule form offers six the next morning and turns into a time the server takes', () => {
  assert.equal(defaultTiming(NOW).at, '2026-12-29T06:00');
  assert.equal(defaultTiming(new Date(2026, 11, 28, 5, 0)).at, '2026-12-28T06:00');
  const timing = defaultTiming(NOW);
  assert.deepEqual(whenFrom('once', timing), { type: 'once', at: new Date(2026, 11, 29, 6, 0).getTime() });
  assert.deepEqual(whenFrom('recurring', { ...timing, repeat: 'weekdays' }), { type: 'recurring', time: '06:00', days: [1, 2, 3, 4, 5] });
  assert.equal(timingReady('recurring', { ...timing, repeat: 'chosen', days: [] }), false);
  assert.equal(timingReady('recurring', { ...timing, repeat: 'chosen', days: [2] }), true);
  assert.equal(timingReady('once', { ...timing, at: '' }), false);
});

test('a saved time goes back into the form unchanged', () => {
  for (const days of [[0, 1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5], [2, 6]]) {
    const when = { type: 'recurring', time: '18:30', days };
    assert.deepEqual(whenFrom('recurring', timingFrom(when, NOW)), when);
  }
  const once = { type: 'once', at: new Date(2026, 11, 30, 9, 15).getTime() };
  assert.deepEqual(whenFrom('once', timingFrom(once, NOW)), once);
  assert.equal(timingFrom({ type: 'once', at: now - 1 }, NOW).at, '2026-12-29T06:00', 'a past time starts from the default');
});

test('the status line says when it runs next, or what it waits for', () => {
  const base = { when: { type: 'recurring', time: '06:00', days: [1, 2, 3, 4, 5] }, nextAt: new Date(2026, 11, 29, 6, 0).getTime(), plan: { status: 'ready' }, lastRun: null };
  assert.match(scheduleStatus(base, now), /^Weekdays at 6:00.* · next Tue/);
  assert.match(scheduleStatus({ ...base, nextAt: now - 1, lastRun: { waiting: true } }, now), /waiting for the last run/);
  assert.match(scheduleStatus({ ...base, nextAt: now - 1, plan: { status: 'exploring' } }, now), /once the explorer finishes/);
  const lastRun = { startedAt: now, status: 'done', waiting: false };
  assert.match(scheduleStatus({ ...base, endedAt: now, lastRun }, now), /^Ran Mon.*: done$/);
  assert.match(scheduleStatus({ ...base, endedAt: now, lastRun: { ...lastRun, status: 'error' } }, now), /: failed$/);
});
