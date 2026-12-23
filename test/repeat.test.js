import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Repeats } from '../server/repeats.js';
import { buildPrompt } from '../server/agents/prompt.js';
import { REPEAT_DONE_FILE } from '../shared/repeat.js';

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 12, 0, 0);

/** A fake Runs: chats are plain objects; tests flip `running`, `checkIn` and `queue` on them. */
function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-repeat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const chats = new Map();
  const runs = {
    isRunning: (id) => Boolean(chats.get(id)?.running),
    load: (id) => chats.get(id),
    store: { outboxDir: (id, turnId) => path.join(dir, 'sessions', id, 'outbox', turnId) },
  };
  const started = [];
  const startChat = (options) => {
    const id = `chat${started.length + 1}`;
    started.push({ id, ...options });
    chats.set(id, { id, running: true, turns: [{ id: 't1', role: 'agent' }] });
    return id;
  };
  const file = path.join(dir, 'repeats.json');
  const make = () => {
    const repeats = new Repeats({ runs, file, startChat });
    repeats.start();
    t.after(() => repeats.stopTimers());
    return repeats;
  };
  const finish = (id) => { chats.get(id).running = false; };
  return { make, started, chats, finish, runs, file };
}

const base = { projectId: 'demo', agent: 'echo', text: 'Finish the port\nmore detail', everyMinutes: 30 };

test('repeats start a fresh chat each interval, waiting while the previous one is busy', (t) => {
  const { make, started, chats, finish } = setup(t);
  const repeats = make();
  const repeat = repeats.create({ ...base, until: NOW + 120 * MIN });
  assert.equal(started.length, 1, 'the first run starts at once');
  assert.equal(started[0].title, 'Finish the port (run 1)');
  assert.deepEqual(started[0].repeat, { id: repeat.id, run: 1, everyMinutes: 30, until: NOW + 120 * MIN });

  t.mock.timers.tick(30 * MIN);
  assert.equal(started.length, 1, 'run 1 is still working');
  finish('chat1');
  chats.get('chat1').checkIn = { id: 'c', runAt: NOW + 40 * MIN };
  t.mock.timers.tick(MIN);
  assert.equal(started.length, 1, 'a booked check-in counts as busy');
  delete chats.get('chat1').checkIn;
  chats.get('chat1').queue = [{ id: 'q' }];
  t.mock.timers.tick(MIN);
  assert.equal(started.length, 1, 'queued messages count as busy');
  chats.get('chat1').queue = [];
  t.mock.timers.tick(MIN);
  assert.equal(started.length, 2);
  assert.equal(started[1].repeat.run, 2);
  assert.deepEqual(repeats.list('demo')[0].sessionIds, ['chat1', 'chat2']);

  finish('chat2');
  t.mock.timers.tick(30 * MIN);
  assert.equal(started.length, 3, 'next run is one interval after the last start');
  finish('chat3');
  t.mock.timers.tick(60 * MIN);
  assert.equal(started.length, 3, 'nothing starts at or after the end time');
  assert.equal(repeats.list('demo')[0].endReason, 'finished');
});

test('a run that saves the done file stops the repeat', (t) => {
  const { make, started, finish, runs } = setup(t);
  const repeats = make();
  repeats.create({ ...base, until: NOW + 600 * MIN });
  finish('chat1');
  const outbox = runs.store.outboxDir('chat1', 't1');
  fs.mkdirSync(outbox, { recursive: true });
  fs.writeFileSync(path.join(outbox, REPEAT_DONE_FILE), 'done');
  t.mock.timers.tick(30 * MIN);
  assert.equal(started.length, 1);
  assert.equal(repeats.list('demo')[0].endReason, 'done');
});

test('stopping a repeat cancels later runs', (t) => {
  const { make, started, finish } = setup(t);
  const repeats = make();
  const repeat = repeats.create({ ...base, until: NOW + 600 * MIN });
  finish('chat1');
  assert.equal(repeats.stop(repeat.id).endReason, 'stopped');
  t.mock.timers.tick(60 * MIN);
  assert.equal(started.length, 1);
  assert.equal(repeats.stop('nope'), null);
});

test('repeats survive a restart and are validated', (t) => {
  const { make, started, finish } = setup(t);
  const first = make();
  first.create({ ...base, until: NOW + 600 * MIN });
  first.stopTimers();
  finish('chat1');
  make(); // a new server process reads repeats.json
  t.mock.timers.tick(30 * MIN);
  assert.equal(started.length, 2);

  const repeats = make();
  assert.throws(() => repeats.create({ ...base, everyMinutes: 2, until: NOW + 60 * MIN }), /every 5 to 1440 minutes/);
  assert.throws(() => repeats.create({ ...base, until: NOW - 1 }), /future end time/);
  assert.throws(() => repeats.create({ ...base, until: NOW + 8 * 24 * 60 * MIN }), /within 7 days/);
});

test('a chat that fails to start is not saved as a repeat', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-repeat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repeats = new Repeats({ runs: {}, file: path.join(dir, 'r.json'), startChat: () => { throw new Error('no agent'); } });
  assert.throws(() => repeats.create({ ...base, until: Date.now() + 60 * MIN }), /no agent/);
  assert.deepEqual(repeats.list('demo'), []);
});

test('repeat runs tell the agent how to stop the repeat', () => {
  const prompt = buildPrompt({ text: 'port it', outboxDir: '/out', repeat: { run: 3, everyMinutes: 30, until: NOW } });
  assert.match(prompt, /This is run 3 of a repeating instruction/);
  assert.match(prompt, /every 30 minutes/);
  assert.match(prompt, new RegExp(`save ${REPEAT_DONE_FILE} in /out`));
  assert.doesNotMatch(buildPrompt({ text: 'port it', outboxDir: '/out' }), /repeating/);
});

test('a locked file does not stop the server: the save is retried and the repeat carries on', (t) => {
  const { make, started, finish, runs, file } = setup(t);
  t.mock.method(console, 'error', () => {});
  const repeats = make();
  repeats.create({ ...base, until: NOW + 120 * MIN });
  finish('chat1');
  const load = runs.load;
  runs.load = () => { throw Object.assign(new Error('chat file locked'), { code: 'EPERM' }); };
  t.mock.timers.tick(30 * MIN);
  assert.equal(started.length, 1, 'cannot tell whether run 1 is done yet');
  runs.load = load;

  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('list locked'), { code: 'EPERM' }); });
  t.mock.timers.tick(MIN);
  assert.equal(started.length, 2, 'the next run started');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].sessionIds.length, 1, 'not saved yet');
  rename.mock.restore();
  t.mock.timers.tick(1000);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8'))[0].sessionIds, ['chat1', 'chat2']);
});
