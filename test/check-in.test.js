import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Runs } from '../server/runs.js';
import { Store } from '../server/store.js';
import { loadConfig } from '../server/config.js';
import { Approvals } from '../server/approvals.js';
import { buildPrompt } from '../server/agents/prompt.js';
import { parseCheckIn, recentCheckIns, describeUntil, MAX_CHECK_INS_PER_DAY } from '../shared/check-in.js';
import { CheckInWatch, processAlive } from '../server/check-in-watch.js';

test('check-in files are validated', () => {
  assert.deepEqual(parseCheckIn('{"minutes": 20.4, "note": " publish the cat "}'), { minutes: 20, note: 'publish the cat' });
  assert.deepEqual(parseCheckIn('﻿{"minutes": "15", "note": "x"}'), { minutes: 15, note: 'x' });
  assert.match(parseCheckIn('nope').error, /not valid JSON/);
  assert.match(parseCheckIn('{"minutes": 1, "note": "x"}').error, /minutes/);
  assert.match(parseCheckIn('{"minutes": 721, "note": "x"}').error, /minutes/);
  assert.match(parseCheckIn('{"minutes": 30, "note": "  "}').error, /note/);
  const now = 10 * 86_400_000;
  const session = { turns: [
    { role: 'user', checkIn: {}, createdAt: now - 1000 },
    { role: 'user', checkIn: {}, createdAt: now - 86_400_001 },
    { role: 'user', createdAt: now - 1000 },
  ] };
  assert.equal(recentCheckIns(session, now), 1);
});

test('the prompt tells agents to book check-ins, and check-in prompts say who sent them', () => {
  const normal = buildPrompt({ text: 'run it then publish', outboxDir: '/out' });
  assert.match(normal, /never promise to report back/);
  assert.match(normal, /save check-in\.json in \/out/);
  assert.match(normal, /detached processes/);
  const checkIn = buildPrompt({ text: 'publish the cat if done', outboxDir: '/out', checkIn: true });
  assert.match(checkIn, /The user did not send this/);
  assert.match(checkIn, /Your note: publish the cat if done/);
  assert.match(checkIn, /blocked or failed, say what is needed and do not book another/);
  assert.doesNotMatch(checkIn, /Instruction:/);
  assert.match(checkIn, /sent your note back on schedule/);
  assert.match(normal, /add "until"/);
  assert.match(buildPrompt({ text: 'x', outboxDir: '/out', checkIn: true, checkInReason: 'process 5 exited' }),
    /sent your note back because process 5 exited\./);
});

test('a check-in with until goes as soon as the process exits, or at its latest time', async (t) => {
  const now = Date.parse('2026-12-15T03:00:00Z');
  const { store, started, plan, createRuns, session, alive } = setup(t, now);
  const runs = createRuns();
  runs.startContinuations();
  alive.add(41868);

  plan.push(JSON.stringify({ minutes: 240, note: 'Check the build agent', until: { pid: 41868 } }));
  runs.submit(session.id, { text: 'Start the build' });
  await idle(runs, session.id);
  assert.deepEqual(store.getSession(session.id).checkIn.until, { pid: 41868 });
  t.mock.timers.tick(5 * 60_000);
  await settle();
  assert.equal(started.length, 1, 'still running, so nothing is sent');

  alive.delete(41868);
  t.mock.timers.tick(30_000);
  await idle(runs, session.id);
  assert.equal(started.length, 2, 'sent within one poll of the exit, not after 4 hours');
  assert.match(started[1].prompt, /because process 41868 exited/);
  const saved = store.getSession(session.id);
  assert.equal(saved.turns.at(-2).checkIn.reason, 'process 41868 exited');
  assert.equal(saved.checkIn, undefined);

  // A process that never exits: the latest time still sends it, and says so.
  alive.add(500);
  plan.push(JSON.stringify({ minutes: 10, note: 'Check the render', until: { pid: 500 } }));
  runs.submit(session.id, { text: 'Start the render' });
  await idle(runs, session.id);
  t.mock.timers.tick(10 * 60_000);
  await idle(runs, session.id);
  assert.equal(started.length, 4);
  assert.match(started[3].prompt, /latest time you set was reached/);
});

test('until blocks are validated and described', () => {
  const ok = (until) => parseCheckIn(JSON.stringify({ minutes: 240, note: 'n', until }));
  assert.deepEqual(ok({ pid: 41868 }), { minutes: 240, note: 'n', until: { pid: 41868 } });
  assert.deepEqual(ok({ file: 'D:/work/a/agent.jsonl', contains: '"type":"result"' }).until,
    { file: 'D:/work/a/agent.jsonl', contains: '"type":"result"', quietMinutes: 20 });
  assert.equal(ok({ file: 'C:\\logs\\x.log', quietMinutes: 0 }).until.quietMinutes, 0);
  assert.match(ok({}).error, /pid or a file/);
  assert.match(ok('soon').error, /object/);
  assert.match(ok({ pid: -3 }).error, /process ID/);
  assert.match(ok({ file: 'relative/log.txt' }).error, /absolute/);
  assert.match(ok({ pid: 5, contains: 'x' }).error, /needs until.file/);
  assert.match(ok({ file: '/x.log', quietMinutes: 1 }).error, /quietMinutes/);
  assert.equal(describeUntil({ pid: 7, file: 'D:/w/agent.jsonl', contains: 'done', quietMinutes: 20 }),
    'process 7 exits, agent.jsonl contains done or agent.jsonl goes 20 min without changes');
  assert.equal(describeUntil({ pid: 7 }), 'process 7 exits');
});

test('the watch spots a dead process, a marker split across writes, and a quiet file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-watch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(processAlive(process.pid), true);
  assert.equal(processAlive(2 ** 31 - 2), false);

  const alive = new Set([10]);
  const watch = new CheckInWatch({ alive: (pid) => alive.has(pid) });
  const byPid = { id: 'a', bookedAt: 0, until: { pid: 10 } };
  assert.equal(watch.check(byPid, 1000), null);
  alive.delete(10);
  assert.equal(watch.check(byPid, 2000), 'process 10 exited');

  const log = path.join(dir, 'agent.jsonl');
  const now = Date.now();
  const byMarker = { id: 'b', bookedAt: now, until: { file: log, contains: '"type":"result"', quietMinutes: 20 } };
  assert.equal(watch.check(byMarker, now), null, 'missing file is not done yet');
  fs.writeFileSync(log, '{"type":"assistant"}\n{"type":"res');
  assert.equal(watch.check(byMarker, now), null);
  fs.appendFileSync(log, 'ult","ok":true}\n');
  assert.match(watch.check(byMarker, now), /contains "type":"result"/);
  fs.appendFileSync(log, 'more\n');
  assert.match(watch.check(byMarker, now), /contains/, 'a met condition sticks');

  const quietLog = path.join(dir, 'quiet.log');
  fs.writeFileSync(quietLog, 'working\n');
  const stamp = new Date(now - 30 * 60_000);
  fs.utimesSync(quietLog, stamp, stamp);
  const quiet = { id: 'c', bookedAt: now - 60 * 60_000, until: { file: quietLog, contains: 'DONE', quietMinutes: 20 } };
  assert.equal(watch.check(quiet, now - 15 * 60_000), null, '15 min since the last write');
  watch.forget('c');
  assert.match(watch.check(quiet, now), /has not changed for 20 minutes/);
  const off = { id: 'd', bookedAt: now - 60 * 60_000, until: { file: quietLog, contains: 'DONE', quietMinutes: 0 } };
  assert.equal(watch.check(off, now), null, 'quietMinutes 0 turns the hang rule off');
});

function setup(t, now) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-checkin-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new Store(dataDir);
  const config = loadConfig({ file: null, overrides: { dataDir, projectRoots: [] } });
  const started = [];
  // Each run may book a check-in by writing its file, like a real agent would.
  const plan = [];
  const echo = { start({ prompt, text, model, effort, outboxDir }) {
    started.push({ prompt, text, model, effort });
    const booking = plan.shift();
    if (booking) fs.writeFileSync(path.join(outboxDir, 'check-in.json'), booking);
    return { cancel() {}, done: Promise.resolve({ code: 0 }) };
  } };
  const alive = new Set();
  const createRuns = () => {
    const runs = new Runs({ store, config, adapters: { echo: { adapter: echo } },
      checkInWatch: new CheckInWatch({ alive: (pid) => alive.has(pid) }),
      approvals: new Approvals(), approvalUrl: () => 'http://localhost/internal/approval' });
    t.after(() => runs.stopContinuations());
    return runs;
  };
  const session = store.createSession({ agent: 'echo', projectId: 'scratch' });
  return { store, started, plan, createRuns, session, alive };
}

const settle = () => new Promise(setImmediate);
async function idle(runs, id) {
  for (let i = 0; i < 1000 && runs.isRunning(id); i++) await settle();
  assert.equal(runs.isRunning(id), false);
}

test('a booked check-in sends the note back, survives a restart, and can be cancelled', async (t) => {
  const now = Date.parse('2026-11-26T03:00:00Z');
  const { store, started, plan, createRuns, session } = setup(t, now);
  const runs = createRuns();
  runs.startContinuations();

  plan.push(JSON.stringify({ minutes: 20, note: 'Check the Neon runs; publish both when done' }));
  runs.submit(session.id, { text: 'Run cyborg and cat, then publish', model: 'echo-small', effort: 'high' });
  await idle(runs, session.id);
  const booked = store.getSession(session.id).checkIn;
  assert.equal(booked.runAt, now + 20 * 60_000);
  assert.equal(booked.note, 'Check the Neon runs; publish both when done');
  assert.equal(fs.existsSync(path.join(store.outboxDir(session.id, booked.turnId), 'check-in.json')), false);

  // The user asks something else meanwhile: the booking stays.
  runs.submit(session.id, { text: 'Unrelated question' });
  await idle(runs, session.id);
  assert.equal(store.getSession(session.id).checkIn.id, booked.id);

  // Server restarts before it is due.
  runs.stopContinuations();
  const restarted = createRuns();
  restarted.startContinuations();
  t.mock.timers.tick(20 * 60_000 - 1);
  assert.equal(started.length, 2);
  plan.push(JSON.stringify({ minutes: 30, note: 'Still running; check again' }));
  t.mock.timers.tick(1);
  await idle(restarted, session.id);
  assert.equal(started.length, 3);
  assert.equal(started[2].text, booked.note);
  assert.match(started[2].prompt, /The user did not send this/);
  assert.deepEqual([started[2].model, started[2].effort], ['echo-small', 'high']);
  const after = store.getSession(session.id);
  assert.ok(after.turns.at(-2).checkIn, 'the sent note is marked as a check-in');
  assert.equal(after.checkIn.note, 'Still running; check again');

  assert.equal(restarted.cancelCheckIn(session.id, after.checkIn.id), true);
  t.mock.timers.tick(30 * 60_000);
  await settle();
  assert.equal(started.length, 3);
  assert.equal(store.getSession(session.id).checkIn, undefined);
});

test('Check in now sends the booked note at once and clears the timer', async (t) => {
  const { store, started, plan, createRuns, session } = setup(t, 50_000);
  const runs = createRuns();
  runs.startContinuations();
  plan.push('{"minutes": 30, "note": "Check the render"}');
  runs.submit(session.id, { text: 'Start the render', model: 'echo-small', effort: 'high' });
  await idle(runs, session.id);
  const booked = store.getSession(session.id).checkIn;
  assert.throws(() => runs.sendCheckInNow(session.id, 'wrong-id'), /no longer booked/);
  runs.sendCheckInNow(session.id, booked.id);
  await idle(runs, session.id);
  assert.equal(started.length, 2);
  assert.equal(started[1].text, 'Check the render');
  assert.match(started[1].prompt, /The user did not send this/);
  assert.deepEqual([started[1].model, started[1].effort], ['echo-small', 'high']);
  assert.equal(store.getSession(session.id).checkIn, undefined);
  assert.throws(() => runs.sendCheckInNow(session.id, booked.id), /no longer booked/);
  t.mock.timers.tick(30 * 60_000);
  await settle();
  assert.equal(started.length, 2, 'the timer does not send it again');
});

test('a check-in still uses the harness that booked it after a handoff', async (t) => {
  const { store, started, plan, createRuns, session } = setup(t, 10_000);
  const runs = createRuns();
  runs.adapters.receiver = { adapter: runs.adapters.echo.adapter };
  runs.startContinuations();
  plan.push('{"minutes": 2, "note": "Check the job"}');
  runs.submit(session.id, { text: 'Start the job', model: 'echo-small', effort: 'high' });
  await idle(runs, session.id);
  runs.submit(session.id, { handoffAgent: 'receiver' });
  await idle(runs, session.id);

  t.mock.timers.tick(120_000);
  await idle(runs, session.id);
  const saved = store.getSession(session.id);
  assert.equal(saved.agent, 'receiver');
  assert.equal(saved.turns.at(-1).agent, 'echo');
  assert.deepEqual([started[2].text, started[2].model, started[2].effort], ['Check the job', 'echo-small', 'high']);
});

test('a due check-in waits for a running turn, and bad or excess bookings are reported', async (t) => {
  const now = Date.parse('2026-11-26T03:00:00Z');
  const { store, started, plan, createRuns, session } = setup(t, now);
  const runs = createRuns();
  runs.startContinuations();

  plan.push('{"minutes": 5000, "note": "too long"}');
  runs.submit(session.id, { text: 'go' });
  await idle(runs, session.id);
  let latest = store.getSession(session.id);
  assert.equal(latest.checkIn, undefined);
  assert.match(latest.turns.at(-1).text, /Check-in not booked: minutes must be/);

  // Busy chat: the check-in retries a minute later instead of colliding.
  latest.checkIn = { id: 'c1', turnId: latest.turns.at(-1).id, note: 'check', runAt: Date.now(), bookedAt: now };
  store.saveSession(latest);
  const live = { resolve: null };
  const slow = runs.adapters.echo.adapter.start;
  runs.adapters.echo.adapter.start = (opts) => {
    started.push({ text: opts.text });
    return { cancel() {}, done: new Promise((resolve) => { live.resolve = resolve; }) };
  };
  runs.submit(session.id, { text: 'long job' });
  runs.adapters.echo.adapter.start = slow;
  t.mock.timers.tick(0);
  assert.equal(started.length, 2);
  live.resolve({ code: 0 });
  await idle(runs, session.id);
  t.mock.timers.tick(60_000);
  await idle(runs, session.id);
  assert.deepEqual(started.map((s) => s.text), ['go', 'long job', 'check']);

  // Daily cap.
  latest = store.getSession(session.id);
  for (let i = 0; i < MAX_CHECK_INS_PER_DAY; i++) latest.turns.push({ id: `u${i}`, role: 'user', text: 'x', checkIn: {}, createdAt: Date.now() });
  store.saveSession(latest);
  plan.push('{"minutes": 10, "note": "again"}');
  runs.submit(session.id, { text: 'one more' });
  await idle(runs, session.id);
  latest = store.getSession(session.id);
  assert.equal(latest.checkIn, undefined);
  assert.match(latest.turns.at(-1).text, /check-ins already ran/);
});
