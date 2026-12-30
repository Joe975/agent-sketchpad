import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Schedules } from '../server/schedules.js';
import { buildPrompt } from '../server/agents/prompt.js';
import { buildClaudeArgs } from '../server/agents/claude.js';
import { projectListing } from '../server/agents/antigravity.js';
import { startAntigravityAcp } from '../server/agents/antigravity-acp.js';
import { describeWhen, nextRun, openQuestions, parsePlan, parseWhen, planMarkdown } from '../shared/schedule.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const local = (...args) => new Date(...args).getTime();
const NOW = local(2026, 11, 28, 20, 0); // Monday 28 December, 8 pm on this PC's clock
const SIX_AM = local(2026, 11, 29, 6, 0);

const block = (value) => `Had a look.\n\n\`\`\`schedule-plan\n${JSON.stringify(value)}\n\`\`\``;
const PLAN = block({ plan: '1. Build it\n2. Test it', questions: [{ question: 'Which rig?', assumption: 'The sprint rig.' }], needs: ['Publishing'] });

/** A fake Runs: chats are plain objects, and tests end them with finish(). */
function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-schedule-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const chats = new Map();
  const cancelled = [];
  const runs = Object.assign(new EventEmitter(), {
    isRunning: (id) => Boolean(chats.get(id)?.running),
    load: (id) => chats.get(id) ?? null,
    save: (session) => runs.emit('session', session),
    cancel: (id) => cancelled.push(id),
    store: { sessionDir: (id) => path.join(dir, 'sessions', id) },
  });
  const started = [];
  const fail = { next: null };
  const startChat = (options) => {
    if (fail.next) { const error = fail.next; fail.next = null; throw error; }
    const id = `chat${started.length + 1}`;
    started.push({ id, ...options });
    chats.set(id, { id, running: true, schedule: { id: options.schedule.id, role: options.schedule.role },
      turns: [{ id: `${id}-t1`, role: 'agent', status: 'running', text: '' }] });
    return id;
  };
  const finish = (id, text = 'All done.', status = 'done') => {
    const chat = chats.get(id);
    chat.running = false;
    Object.assign(chat.turns.at(-1), { status, text });
    runs.emit('session', chat);
  };
  const file = path.join(dir, 'schedules.json');
  const make = () => {
    const schedules = new Schedules({ runs, file, startChat });
    schedules.start();
    t.after(() => schedules.stopTimers());
    return schedules;
  };
  return { make, started, chats, cancelled, finish, fail, runs, file };
}

const once = { projectId: 'demo', agent: 'echo', text: 'Port the rig\nmore detail', when: { type: 'once', at: SIX_AM } };
const daily = { ...once, when: { type: 'recurring', time: '06:00', days: [0, 1, 2, 3, 4, 5, 6] } };

test('times: validation, next run and wording', () => {
  assert.match(parseWhen({ type: 'once', at: NOW - 1 }, NOW).error, /future/);
  assert.match(parseWhen({ type: 'once', at: NOW + 400 * DAY }, NOW).error, /within a year/);
  assert.match(parseWhen({ type: 'recurring', time: '25:00', days: [1] }, NOW).error, /time of day/);
  assert.match(parseWhen({ type: 'recurring', time: '06:00', days: [] }, NOW).error, /one day/);
  assert.match(parseWhen({ type: 'recurring', time: '06:00', days: [7] }, NOW).error, /one day/);
  assert.match(parseWhen(undefined, NOW).error, /when/);
  const weekdays = parseWhen({ type: 'recurring', time: '06:00', days: [5, 1, 2, 3, 4, 1] }, NOW).when;
  assert.deepEqual(weekdays.days, [1, 2, 3, 4, 5]);
  assert.equal(nextRun(weekdays, NOW), SIX_AM);
  assert.equal(nextRun(weekdays, local(2027, 0, 1, 6, 0)), local(2027, 0, 4, 6, 0), 'Friday 6 am moves on to Monday');
  assert.equal(nextRun({ type: 'recurring', time: '21:00', days: [1] }, NOW), local(2026, 11, 28, 21, 0), 'later the same day');
  assert.equal(nextRun({ type: 'recurring', time: '20:00', days: [1] }, NOW), local(2027, 0, 4, 20, 0), 'never the same moment twice');
  assert.match(describeWhen(weekdays), /^Weekdays at 6:00/);
  assert.match(describeWhen({ ...weekdays, days: [1, 4] }), /^Mon, Thu at 6:00/);
});

test('a locked file does not stop the server: the run goes ahead and the list is saved later', (t) => {
  const { make, started, finish, runs, file } = setup(t);
  const schedules = make();
  schedules.create(daily);
  finish('chat1', PLAN);
  t.mock.timers.tick(SIX_AM - NOW);
  finish('chat2');
  const { load } = runs;
  runs.load = () => { throw Object.assign(new Error('chat file locked'), { code: 'EPERM' }); };
  t.mock.timers.tick(DAY);
  assert.equal(started.length, 2, 'cannot tell yet whether the last run is done');
  runs.load = load;

  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('list locked'), { code: 'EPERM' }); });
  t.mock.timers.tick(MIN);
  assert.equal(started.length, 3, 'the next run started');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].runs.length, 1, 'not saved yet');
  rename.mock.restore();
  t.mock.timers.tick(1000);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].runs.length, 2);
});

test('a plan block is read, and anything malformed is not', () => {
  const parsed = parsePlan(PLAN);
  assert.equal(parsed.plan, '1. Build it\n2. Test it');
  assert.equal(parsed.intro, 'Had a look.');
  assert.deepEqual(parsed.questions, [{ question: 'Which rig?', assumption: 'The sprint rig.' }]);
  assert.match(planMarkdown(parsed), /If you don't answer: The sprint rig\./);
  assert.doesNotMatch(planMarkdown(parsed), /schedule-plan/);
  assert.equal(parsePlan(block({ plan: 'Run:\n```\nnpm test\n```\nDone' })).plan, 'Run:\n```\nnpm test\n```\nDone', 'code fences inside the plan');
  assert.deepEqual(parsePlan(block({ plan: 'x', questions: [{ assumption: 'no question' }, null], needs: 'none' })).questions, []);
  for (const bad of ['', null, 'No block here', '```schedule-plan\n{oops\n```', block({ questions: [] })]) assert.equal(parsePlan(bad), null);
});

test('saving starts a read-only explorer, and the run starts on time with unanswered questions', (t) => {
  const { make, started, finish, chats } = setup(t);
  const schedules = make();
  const { id } = schedules.create(once);
  assert.equal(started.length, 1);
  assert.equal(started[0].readOnly, true);
  assert.equal(started[0].title, 'Plan: Port the rig');
  assert.match(started[0].schedule.note, /whether or not the user replies/);
  assert.match(started[0].schedule.note, /if the user's instruction asks for one, plan it in and don't ask again/);

  finish('chat1', PLAN);
  const { plan } = schedules.get(id);
  assert.equal(plan.status, 'ready');
  assert.equal(openQuestions(schedules.get(id)), 1);
  assert.match(chats.get('chat1').turns[0].text, /\*\*Plan\*\*/, 'the planning chat shows a readable plan');

  t.mock.timers.tick(SIX_AM - NOW - 1);
  assert.equal(started.length, 1, 'not early');
  t.mock.timers.tick(1);
  assert.equal(started.length, 2);
  assert.ok(!started[1].readOnly);
  assert.equal(started[1].text, once.text);
  assert.match(started[1].schedule.note, /1\. Build it/);
  assert.match(started[1].schedule.note, /Which rig\?\n {2}Not answered\. Assume: The sprint rig\./);
  assert.match(started[1].schedule.note, /list any assumptions/);
  assert.match(started[1].schedule.note, /do one only if the user's instruction or one of their answers asks for it/);
  assert.doesNotMatch(started[1].schedule.note, /running late/);
  assert.equal(openQuestions(schedules.get(id)), 0, 'nothing left to ask once it has run');

  finish('chat2', 'Ported.');
  assert.equal(schedules.get(id).lastRun.text, 'Ported.');
  t.mock.timers.tick(DAY);
  assert.equal(started.length, 2, 'a one-off runs once');
  t.mock.timers.tick(7 * DAY);
  assert.deepEqual(schedules.list(), [], 'finished tasks drop off after a week');
});

test('answers and plan edits reach the run', (t) => {
  const { make, started, finish } = setup(t);
  const schedules = make();
  const { id } = schedules.create(once);
  assert.throws(() => schedules.updatePlan(id, { text: 'Mine' }), /Wait for the explorer/);
  finish('chat1', PLAN);
  const [question] = schedules.get(id).plan.questions;
  schedules.updatePlan(id, { answers: { [question.id]: ' The walk rig, then publish ' } });
  assert.equal(openQuestions(schedules.get(id)), 0);
  assert.throws(() => schedules.updatePlan(id, { answers: { gone: 'x' } }), /questions changed/);
  assert.throws(() => schedules.updatePlan(id, { text: ' ' }), /Enter a plan/);
  schedules.updatePlan(id, { text: '1. Only the walk rig' });
  schedules.runNow(id);
  assert.match(started[1].schedule.note, /the user's answer: The walk rig, then publish/);
  assert.match(started[1].schedule.note, /the user edited the plan\.[^]*1\. Only the walk rig/);
  assert.match(started[1].schedule.note, /instruction, their edited plan or one of their answers/);
  t.mock.timers.tick(DAY);
  assert.equal(started.length, 2, 'running a one-off now uses it up');
});

test('accepting the assumptions clears the questions', (t) => {
  const { make, finish } = setup(t);
  const schedules = make();
  const { id } = schedules.create(daily);
  finish('chat1', PLAN);
  assert.equal(openQuestions(schedules.updatePlan(id, { accepted: true })), 0);
});

test('a recurring task explores once, waits for the last run, and passes on its result', (t) => {
  const { make, started, finish, chats } = setup(t);
  const schedules = make();
  const { id } = schedules.create(daily);
  finish('chat1', PLAN);
  t.mock.timers.tick(SIX_AM - NOW);
  assert.equal(started.length, 2);
  assert.equal(schedules.get(id).nextAt, SIX_AM + DAY);
  t.mock.timers.tick(DAY + 10 * MIN);
  assert.equal(started.length, 2, 'the last run is still working');
  finish('chat2', 'Left the publish step for you.');
  chats.get('chat2').checkIn = { id: 'c' };
  t.mock.timers.tick(MIN);
  assert.equal(started.length, 2, 'a booked check-in counts as working');
  delete chats.get('chat2').checkIn;
  t.mock.timers.tick(MIN);
  assert.equal(started.length, 3);
  assert.equal(started[2].schedule.role, 'run', 'no second explorer');
  assert.match(started[2].schedule.note, /ended as "done"[^]*Left the publish step for you\./);
  assert.match(started[2].schedule.note, /running late/);
  assert.equal(schedules.get(id).nextAt, SIX_AM + 2 * DAY);
});

test('changing the instruction plans again; changing only the time does not', (t) => {
  const { make, started, finish, cancelled } = setup(t);
  const schedules = make();
  const { id } = schedules.create(once);
  schedules.update(id, { text: 'Port the other rig' });
  assert.equal(started.length, 2);
  assert.deepEqual(cancelled, ['chat1'], 'the outdated explorer stops');
  finish('chat1', PLAN);
  assert.equal(schedules.get(id).plan.status, 'exploring', 'its late reply is ignored');
  finish('chat2', PLAN);
  schedules.update(id, { when: { type: 'once', at: SIX_AM + HOUR } });
  assert.equal(started.length, 2);
  t.mock.timers.tick(SIX_AM - NOW);
  assert.equal(started.length, 2, 'the old time no longer applies');
  t.mock.timers.tick(HOUR);
  assert.equal(started.length, 3);
  assert.throws(() => schedules.update(id, { text: 'Again' }), /Choose a new time/);
  schedules.update(id, { when: { type: 'once', at: SIX_AM + DAY } });
  finish('chat3');
  t.mock.timers.tick(DAY);
  assert.equal(started.length, 4, 'a finished one-off can be booked again');
});

test('the run goes ahead without a plan when the explorer fails or hangs', (t) => {
  const { make, started, finish, chats } = setup(t);
  const schedules = make();
  const failed = schedules.create(once);
  finish('chat1', 'Usage limit reached', 'error');
  assert.equal(schedules.get(failed.id).plan.status, 'failed');
  assert.match(schedules.get(failed.id).plan.error, /Usage limit/);
  t.mock.timers.tick(SIX_AM - NOW);
  assert.match(started[1].schedule.note, /There is no plan from the explorer/);

  const hung = schedules.create({ ...once, when: { type: 'once', at: SIX_AM + MIN } });
  assert.throws(() => schedules.runNow(hung.id), /Wait for the explorer/);
  t.mock.timers.tick(10 * MIN);
  assert.equal(started.length, 3, 'a working explorer gets time to finish');
  t.mock.timers.tick(10 * MIN);
  assert.equal(started.length, 4, 'but not forever');
  assert.equal(chats.get('chat3').running, true);
});

test('a reply without a block becomes the plan, and a later message in that chat can replace it', (t) => {
  const { make, finish, chats } = setup(t);
  const schedules = make();
  const { id } = schedules.create(daily);
  finish('chat1', 'Just run the tests.');
  assert.equal(schedules.get(id).plan.text, 'Just run the tests.');
  const chat = chats.get('chat1');
  assert.match(schedules.followUpNote(chat), /Just run the tests\./);
  const say = (text) => {
    chat.running = true;
    chat.turns.push({ id: `t${chat.turns.length}`, role: 'agent', status: 'running', text: '' });
    finish('chat1', text);
  };
  say('Sure, no change.');
  assert.equal(schedules.get(id).plan.text, 'Just run the tests.');
  say(PLAN);
  assert.equal(schedules.get(id).plan.text, '1. Build it\n2. Test it');
  schedules.remove(id);
  assert.equal(schedules.followUpNote(chat), null, 'an ordinary chat once the task is gone');
});

test('a missed time runs once when Sketchpad is back, and a lost explorer is reported', (t) => {
  const { make, started, finish, chats } = setup(t);
  const first = make();
  const { id } = first.create(daily);
  finish('chat1', PLAN);
  first.create({ ...once, when: { type: 'once', at: NOW + 30 * DAY } });
  first.stopTimers();
  chats.get('chat2').running = false; // the server died mid-exploration
  t.mock.timers.tick(3 * DAY);
  assert.equal(started.length, 2);
  const second = make();
  t.mock.timers.tick(1);
  assert.equal(started.length, 3, 'one catch-up run, not three');
  assert.match(started[2].schedule.note, /running late/);
  assert.equal(second.get(id).nextAt, SIX_AM + 3 * DAY);
  assert.match(second.list().find((s) => s.id !== id).plan.error, /restarted/);
});

test('a run that cannot start is retried, and a task that cannot start its explorer is not saved', (t) => {
  const { make, started, finish, fail } = setup(t);
  const schedules = make();
  fail.next = new Error('no agent');
  assert.throws(() => schedules.create(once), /no agent/);
  assert.deepEqual(schedules.list(), []);
  const { id } = schedules.create(once);
  finish('chat1', PLAN);
  fail.next = new Error('no agent');
  t.mock.timers.tick(SIX_AM - NOW);
  assert.match(schedules.get(id).error, /could not start/);
  assert.equal(started.length, 1);
  t.mock.timers.tick(5 * MIN);
  assert.equal(started.length, 2);
  assert.equal(schedules.get(id).error, undefined);
});

test('cancelling stops the explorer and the run; deleting the planning chat keeps the run', (t) => {
  const { make, started, cancelled, chats } = setup(t);
  const schedules = make();
  const gone = schedules.create(once);
  schedules.remove(gone.id);
  assert.deepEqual(cancelled, ['chat1']);
  assert.throws(() => schedules.get(gone.id), /gone/);
  const kept = schedules.create(once);
  chats.delete('chat2');
  schedules.forgetChat('chat2');
  assert.equal(schedules.get(kept.id).plan.status, 'failed');
  t.mock.timers.tick(SIX_AM - NOW);
  assert.equal(started.length, 3);
});

test('a read-only Antigravity may read, is refused commands, and carries on after a refusal', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-agy-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  // The adapter runs `<command> acp`, so the fixture is a script called acp.
  fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'antigravity-acp-readonly.cjs'), path.join(cwd, 'acp'));
  assert.match(projectListing(cwd), /^Files in [^]*\nacp/);
  const events = [];
  const { code } = await startAntigravityAcp({ command: process.execPath, prompt: 'Plan it', cwd, mode: 'plan', readOnly: true,
    onEvent: (event) => events.push(event), requestApproval: async () => ({ allow: false }) }).done;
  assert.equal(code, 0);
  assert.deepEqual(events.at(-1), { type: 'result', text: 'Second try: true', isError: false });
  assert.equal(events.filter((event) => event.type === 'denied').length, 1);
});

test('prompts and Claude arguments for a read-only explorer', () => {
  const prompt = buildPrompt({ text: 'Port it', outboxDir: '/out', scheduled: true, scheduleNote: 'NOTE', readOnly: true });
  assert.match(prompt, /Sketchpad started this for a task the user scheduled/);
  assert.match(prompt, /Instruction: Port it\n\nNOTE/);
  assert.doesNotMatch(prompt, /\/out/);
  assert.match(buildPrompt({ text: 'Port it', outboxDir: '/out' }), /The user sent this[^]*check-in\.json in \/out/);
  const args = buildClaudeArgs({ readOnly: true, permissionMode: 'auto' });
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'plan');
  assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none');
  assert.ok(!args.includes('auto'));
});
