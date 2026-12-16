import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Runs } from '../server/runs.js';
import { Store } from '../server/store.js';
import { loadConfig } from '../server/config.js';
import { Approvals } from '../server/approvals.js';
import { continuationTurn, suggestedReset } from '../shared/continuation.js';

const reportAt = Date.parse('2026-11-24T22:49:00Z');
const resetAt = Date.parse('2026-11-25T00:00:00Z');
const limit = {
  id: 'limit-turn', role: 'agent', agent: 'echo', projectId: 'scratch', status: 'error',
  text: "You've hit your 5-hour limit · resets 1pm (Pacific/Auckland)",
  finishedAt: reportAt, model: 'echo-small', effort: 'high',
};

test('usage resets use the failed turn date and provider time zone', () => {
  assert.equal(suggestedReset(limit), resetAt);
  assert.equal(suggestedReset({ ...limit, finishedAt: Date.parse('2026-11-25T09:00Z'),
    text: "You've hit your weekly limit · resets 12:30am (Pacific/Auckland)" }), Date.parse('2026-11-25T11:30Z'));
  assert.equal(suggestedReset({ ...limit, text: 'Usage limit reached' }), null);
  assert.equal(suggestedReset({ ...limit, text: 'Usage limit reached; resets 1pm (Unknown/Zone)' }), null);
  const session = { agent: 'echo', projectId: 'scratch', agentSessions: { 'echo:scratch': 'resume-id' }, turns: [limit] };
  assert.equal(continuationTurn(session), limit);
  assert.equal(continuationTurn({ ...session, agentSessions: {} }), null);
  assert.equal(continuationTurn({ ...session, turns: [{ ...limit, text: 'Agent exited with code 1' }] }), null);
  assert.ok(continuationTurn({ ...session, turns: [{ ...limit, text: 'Earlier reply', log: [{ type: 'error', message: 'Usage limit reached' }] }] }));
});

test('a scheduled continuation fires once after restart and resumes before held messages', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: reportAt });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-continue-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new Store(dataDir);
  const config = loadConfig({ file: null, overrides: { dataDir, projectRoots: [] } });
  const started = [];
  const echo = { start({ text, resumeId, model, effort }) {
    started.push({ text, resumeId, model, effort });
    return { cancel() {}, done: Promise.resolve({ code: 0 }) };
  } };
  const createRuns = () => new Runs({ store, config, adapters: { echo: { adapter: echo } },
    approvals: new Approvals(), approvalUrl: () => 'http://localhost/internal/approval' });
  const session = store.createSession({ agent: 'echo', projectId: 'scratch' });
  session.turns.push(limit);
  session.agentSessions['echo:scratch'] = 'resume-id';
  session.queue = [{ id: 'held', text: 'Held message', files: [] }];
  store.saveSession(session);

  const runs = createRuns();
  runs.startContinuations();
  assert.throws(() => runs.scheduleContinuation(session.id, { turnId: limit.id, runAt: reportAt }), { status: 400 });
  const first = runs.scheduleContinuation(session.id, { turnId: limit.id, runAt: reportAt + 30 });
  assert.throws(() => runs.scheduleContinuation(session.id, { turnId: limit.id, runAt: resetAt }), { status: 409 });
  t.mock.timers.tick(29);
  assert.deepEqual(started, []);
  assert.equal(runs.cancelContinuation(session.id, first.id), true);
  t.mock.timers.tick(1);
  assert.deepEqual(started, []);
  const scheduled = runs.scheduleContinuation(session.id, { turnId: limit.id, runAt: resetAt });
  runs.stopContinuations();
  t.mock.timers.tick(resetAt - Date.now() + 1);
  assert.deepEqual(started, []);

  const restarted = createRuns();
  t.after(() => restarted.stopContinuations());
  assert.deepEqual(store.getSession(session.id).continuation, scheduled);
  restarted.startContinuations();
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.deepEqual(started, [
    { text: 'Continue.', resumeId: 'resume-id', model: 'echo-small', effort: 'high' },
    { text: 'Held message', resumeId: 'resume-id', model: null, effort: null },
  ]);
  assert.equal(store.getSession(session.id).continuation, undefined);
  restarted.stopContinuations();
  restarted.startContinuations();
  t.mock.timers.tick(1000);
  assert.equal(started.length, 2);

  const latest = store.getSession(session.id);
  const secondLimit = { ...limit, id: 'second-limit', finishedAt: Date.now() };
  latest.turns.push(secondLimit);
  store.saveSession(latest);
  restarted.scheduleContinuation(session.id, { turnId: secondLimit.id, runAt: Date.now() + 60_000 });
  restarted.submit(session.id, { text: 'Continue manually' });
  await new Promise(setImmediate);
  t.mock.timers.tick(60_000);
  assert.equal(store.getSession(session.id).continuation, undefined);
  assert.deepEqual(started.slice(2).map((run) => run.text), ['Continue manually']);
});
