import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSubscriptionUsage, runCollector } from '../server/subscription-usage.js';

test('the usage widget reads supported saved quotas and marks expired or stale windows', async (t) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'sketchpad-usage-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const snapshot = path.join(workspace, 'latest.json');
  const observedAt = '2026-11-19T06:00:00.000Z';
  const resetsAt = '2026-11-19T10:00:00.000Z';
  const previousReset = '2026-11-19T06:10:00.000Z';
  const now = Date.parse('2026-11-19T06:30:00Z');
  const usage = createSubscriptionUsage({ snapshot, now: () => now });
  const empty = ['claude', 'codex', 'antigravity'].map((id) => ({ id, observedAt: null, windows: [] }));
  assert.deepEqual(await usage(), empty);

  const provider = (id, windows, status = 'ok', time = observedAt) => ({
    provider: id, observed_at: time, status, windows, plan: 'private plan', error: 'private error',
  });
  const quota = (window, used, resets, scope = null) => ({ scope, window, used_pct: used, resets_at: resets });
  await writeFile(snapshot, JSON.stringify({ providers: [
    provider('openrouter', [quota('credit', 41, null)]),
    provider('claude', [quota('5h', 100, previousReset), quota('weekly', 65, resetsAt)]),
    provider('codex', [quota('weekly', 30, resetsAt), quota('weekly', 120, resetsAt)], 'stale'),
    provider('antigravity', [quota('5h', 0, resetsAt, 'Gemini Flash'), quota('5h', 91, resetsAt, 'Claude Opus')], 'ok',
      '2026-11-19T04:55:00.000Z'),
  ] }));
  const row = (window, usedPct, resets, stale, scope = null) => ({ scope, window, usedPct, resetsAt: resets, stale });
  assert.deepEqual(await usage(), [
    { id: 'claude', observedAt, windows: [row('5h', 100, previousReset, true), row('weekly', 65, resetsAt, false)] },
    { id: 'codex', observedAt, windows: [row('weekly', 30, resetsAt, true)] },
    { id: 'antigravity', observedAt: '2026-11-19T04:55:00.000Z', windows: [row('5h', 0, resetsAt, true, 'Gemini Flash')] },
  ]);
  await writeFile(snapshot, '{');
  assert.deepEqual(await usage(), empty);
});

test('a refresh runs the collector once for overlapping taps, then reads the new snapshot', async (t) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'sketchpad-usage-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const snapshot = path.join(workspace, 'latest.json');
  const observedAt = '2026-11-19T06:00:00.000Z';
  const now = Date.parse('2026-11-19T06:30:00Z');
  let runs = 0;
  let fail = false;
  const collect = async () => {
    runs++;
    if (fail) throw new Error('Usage collector failed');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writeFile(snapshot, JSON.stringify({ providers: [{ provider: 'codex', observed_at: observedAt, status: 'ok',
      windows: [{ scope: null, window: 'weekly', used_pct: 12, resets_at: '2026-11-20T00:00:00.000Z' }] }] }));
  };
  const usage = createSubscriptionUsage({ snapshot, now: () => now, collect });
  assert.equal((await usage()).find(({ id }) => id === 'codex').windows.length, 0);
  assert.equal(runs, 0);
  const [first, second] = await Promise.all([usage({ refresh: true }), usage({ refresh: true })]);
  assert.equal(runs, 1);
  assert.deepEqual(first, second);
  assert.equal(first.find(({ id }) => id === 'codex').windows[0].usedPct, 12);
  fail = true;
  await assert.rejects(usage({ refresh: true }), /collector failed/);
  fail = false;
  await usage({ refresh: true });
  assert.equal(runs, 3);
});

test('the collector runs a forced refresh and only fails on a crash or a missing program', async (t) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'sketchpad-collector-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const script = path.join(workspace, 'collector.js');
  const argsFile = path.join(workspace, 'args.json');
  await writeFile(script, `require('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.exit(Number(process.env.COLLECTOR_EXIT || 0));`);
  await runCollector([process.execPath, script, 'refresh', '--force']);
  assert.deepEqual(JSON.parse(await readFile(argsFile, 'utf8')), ['refresh', '--force']);
  t.after(() => { delete process.env.COLLECTOR_EXIT; });
  process.env.COLLECTOR_EXIT = '1';
  await runCollector([process.execPath, script, 'refresh', '--force']);
  process.env.COLLECTOR_EXIT = '2';
  await assert.rejects(runCollector([process.execPath, script, 'refresh', '--force']), /Usage collector failed/);
  await assert.rejects(runCollector([path.join(workspace, 'missing.exe'), script]), /not found/);
  await assert.rejects(runCollector(null), /No usage refresh command/);
});

test('Update is only offered when a refresh command is configured', () => {
  assert.equal(createSubscriptionUsage({ snapshot: 'x.json' }).canRefresh, false);
  assert.equal(createSubscriptionUsage({ snapshot: 'x.json', refreshCommand: [] }).canRefresh, false);
  assert.equal(createSubscriptionUsage({ snapshot: 'x.json', refreshCommand: ['collector.exe'] }).canRefresh, true);
});
