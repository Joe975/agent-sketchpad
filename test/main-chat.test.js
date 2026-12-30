import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { createServer } from '../server/app.js';
import { loadConfig, ROOT } from '../server/config.js';
import { nextPlanAt } from '../server/main-chat.js';
import { buildClaudeArgs } from '../server/agents/claude.js';
import { TOOLS } from '../server/main-chat-tools.js';

const MIN = 60_000;
const at = (day, hours, minutes = 0) => new Date(2026, 11, day, hours, minutes).getTime();
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A server whose agents run until the test finishes them, keyed by session title. */
async function setup(t, { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-main-')), mainChat = { planTime: '07:00' } } = {}) {
  const runs = [];
  const adapter = {
    mainChat: true, imageMode: 'path', catalog: async () => [],
    start(input) {
      let end;
      const done = new Promise((resolve) => { end = resolve; });
      const run = {
        ...input,
        finish: async (text, isError = false) => {
          input.onEvent({ type: 'result', text, isError });
          end({ code: 0 });
          await settle();
        },
      };
      input.onEvent({ type: 'session', agentSessionId: `agent-${runs.length}` });
      runs.push(run);
      return { cancel: () => end({ code: null, cancelled: true }), done };
    },
  };
  const config = loadConfig({ file: null, overrides: {
    dataDir, projectRoots: [], mainChat,
    extraProjects: [{ name: 'drone', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'sp-drone-')) }],
  } });
  const ctx = createServer({ config, adapters: { fake: { label: 'Fake', adapter } }, webDist: path.join(dataDir, 'none') });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => ctx.server.close(resolve)));
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const post = async (url, body = {}, method = 'POST') => {
    const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${ctx.auth.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  /** A tool call as the MCP server makes it. */
  const tool = async (run, name, args = {}) => {
    const { status, body } = await post('/internal/chats', { secret: run.approval.secret, tool: name, args });
    return { status, text: body.text ?? body.error };
  };
  return { ctx, runs, post, tool, dataDir, main: () => ctx.runs.load(ctx.mainChat.state.sessionId) };
}

/** Restart the main chat's clock under mocked timers. */
function clock(t, ctx, now) {
  ctx.mainChat.stopTimers();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now });
  ctx.mainChat.start();
}

test('the plan is due at its time each day, and a missed one is still due later that day', () => {
  assert.equal(nextPlanAt(at(28, 6), '07:00', '2026-12-27'), at(28, 7));
  assert.equal(nextPlanAt(at(28, 11), '07:00', '2026-12-27'), at(28, 7), 'overdue');
  assert.equal(nextPlanAt(at(28, 11), '07:00', '2026-12-28'), at(29, 7));
  assert.equal(nextPlanAt(at(31, 11), '07:00', '2026-12-31'), new Date(2027, 0, 1, 7).getTime());
});

test('a chat file that cannot be read does not stop the server, and its result is reported later', async (t) => {
  const { ctx, runs } = await setup(t, { mainChat: {} });
  t.mock.method(console, 'error', () => {});
  const chat = ctx.store.createSession({ title: 'Locked', projectId: 'scratch', agent: 'fake' });
  ctx.runs.submit(chat.id, { text: 'Go' });
  await runs[0].finish('Done');
  ctx.mainChat.state.watching = [chat.id];
  const load = ctx.runs.load.bind(ctx.runs);
  const locked = t.mock.method(ctx.runs, 'load', (id) => {
    if (id === chat.id) throw Object.assign(new Error('chat file locked'), { code: 'EPERM' });
    return load(id);
  });
  clock(t, ctx, at(28, 12));
  t.mock.timers.tick(MIN);
  assert.equal(runs.length, 1);
  assert.deepEqual(ctx.mainChat.state.watching, [chat.id], 'still watched');
  locked.mock.restore();
  t.mock.timers.tick(MIN);
  assert.equal(runs.length, 2, 'the main chat is told');
});

test('the daily plan runs once a day in the same chat, with a fresh agent session', async (t) => {
  const { ctx, runs, main } = await setup(t);
  ctx.mainChat.stopTimers();
  fs.rmSync(ctx.mainChat.file);
  ctx.mainChat.state.lastPlanDay = null;
  clock(t, ctx, at(28, 20));
  t.mock.timers.tick(10 * MIN);
  assert.equal(runs.length, 0, 'switched on in the evening: no plan until tomorrow');

  t.mock.timers.setTime(at(29, 7));
  t.mock.timers.tick(MIN);
  assert.equal(runs.length, 1);
  assert.match(runs[0].prompt, /Write the user's plan for today/);
  await runs[0].finish('Plan for Tuesday');
  t.mock.timers.tick(30 * MIN);
  assert.equal(runs.length, 1, 'once a day');

  ctx.runs.submit(main().id, { text: 'What about the drone?' });
  assert.equal(runs[1].resumeId, 'agent-0', 'their messages continue the day');
  await runs[1].finish('It is fine.');

  t.mock.timers.setTime(at(30, 9)); // the PC was asleep at 7
  t.mock.timers.tick(MIN);
  assert.equal(runs.length, 3);
  assert.equal(runs[2].resumeId, null);
  assert.match(runs[2].prompt, /Your last plan said:\nPlan for Tuesday/);
  assert.equal(main().turns.length, 6, 'one lasting chat');
});

test('a plan waits while the main chat is busy', async (t) => {
  const { ctx, runs, post, main } = await setup(t);
  await post('/api/main');
  ctx.mainChat.state.lastPlanDay = '2026-12-28';
  clock(t, ctx, at(29, 6, 59));
  ctx.runs.submit(main().id, { text: 'Hello' });
  t.mock.timers.tick(5 * MIN);
  assert.equal(runs.length, 1);
  await runs[0].finish('Hi');
  t.mock.timers.tick(MIN);
  assert.equal(runs.length, 2);
});

test("it can act on other chats in the user's turns but only suggest in a plan", async (t) => {
  const { ctx, runs, post, tool, main } = await setup(t);
  assert.equal((await post('/api/main')).status, 200);
  assert.equal((await post('/api/main/plan')).status, 201);
  for (const [name, args] of [['start_chat', { project: 'drone', text: 'Fly' }], ['reply_to_chat', { chat: 'x', text: 'y' }], ['stop_chat', { chat: 'x' }], ['mark_read', { chats: [] }]]) {
    const refused = await tool(runs[0], name, args);
    assert.equal(refused.status, 403, name);
    assert.match(refused.text, /only suggest/);
  }
  assert.equal(runs.length, 1, 'nothing started');
  await runs[0].finish('Plan');
  assert.equal((await tool(runs[0], 'list_chats')).status, 403, 'the secret ends with the run');

  await post(`/api/sessions/${main().id}/turns`, { text: 'Start a flight log chat in drone' });
  const started = await tool(runs[1], 'start_chat', { project: 'drone', text: 'Write a flight log', title: 'Flight log' });
  assert.equal(started.status, 200);
  assert.match(runs[2].prompt, /through their main chat/);
  const [chat] = main().turns.at(-1).chats;
  assert.deepEqual([chat.title, chat.projectId, chat.action], ['Flight log', 'drone', 'started']);
  assert.equal((await tool(runs[1], 'start_chat', { project: 'nope', text: 'x' })).status, 400);
  assert.equal((await tool(runs[1], 'reply_to_chat', { chat: main().id, text: 'x' })).status, 404, 'never itself');

  assert.match((await tool(runs[1], 'reply_to_chat', { chat: chat.id, text: 'Metric units' })).text, /Queued/);
  await runs[2].finish('Log written');
  assert.equal(runs[3].text, 'Metric units');
  assert.match(runs[3].prompt, /through their main chat/, 'a queued message keeps its origin');
  assert.equal((await tool(runs[1], 'stop_chat', { chat: chat.id })).text, 'Stopped.');
  await settle();
  assert.equal(ctx.runs.load(chat.id).turns.at(-1).status, 'cancelled');
});

test('other chats cannot use the main chat tools', async (t) => {
  const { runs, post, tool } = await setup(t);
  const { body } = await post('/api/sessions', { projectId: 'drone', agent: 'fake' });
  await post(`/api/sessions/${body.id}/turns`, { text: 'Hello' });
  assert.equal(runs[0].mainChat, null);
  assert.equal((await tool(runs[0], 'list_chats')).status, 403);
});

test('listing and reading chats shows what is working, unopened and asked', async (t) => {
  const { runs, post, tool, main } = await setup(t);
  await post('/api/main');
  const chat = async (text) => {
    const { body } = await post('/api/sessions', { projectId: 'drone', agent: 'fake', title: text });
    await post(`/api/sessions/${body.id}/turns`, { text });
    return body.id;
  };
  const finished = await chat('Build the shed');
  await runs[0].finish(`Shed built. ${'x'.repeat(2000)} Do you want a door?`);
  const working = await chat('Paint the shed');
  await post(`/api/sessions/${main().id}/turns`, { text: 'What is going on?' });
  const all = (await tool(runs[2], 'list_chats')).text;
  assert.match(all, /^2 chats/);
  assert.match(all, /the user has not opened the reply/);
  assert.match(all, /Reply: Shed built.*Do you want a door\?/);
  assert.ok(all.length < 1500, 'long replies are cut');
  assert.ok(!all.includes(main().id), 'not itself');
  const running = (await tool(runs[2], 'list_chats', { state: 'working' })).text;
  assert.ok(running.includes(working) && !running.includes(finished));
  assert.match((await tool(runs[2], 'read_chat', { chat: finished })).text, /--- The user,[^\n]*\nBuild the shed/);

  await tool(runs[2], 'mark_read', { chats: [finished] });
  assert.match((await tool(runs[2], 'list_chats', { state: 'unopened' })).text, /^0 chats/);
});

test('a suggestion runs once, when the user taps Start', async (t) => {
  const { ctx, runs, post, tool, main } = await setup(t);
  const { body: old } = await post('/api/sessions', { projectId: 'drone', agent: 'fake', title: 'Shed' });
  await post('/api/main/plan');
  assert.equal((await tool(runs[0], 'suggest', { items: [{ title: 'No project', text: 'x' }] })).status, 400);
  assert.equal((await tool(runs[0], 'suggest', { items: [
    { title: 'Check battery', why: 'It was low', project: 'drone', text: 'Check the battery log' },
    { title: 'Add a door', chat: old.id, text: 'Yes, add a door' },
  ] })).status, 200);
  await runs[0].finish('Plan');
  const turn = main().turns.at(-1);
  assert.equal(runs.length, 1, 'suggesting starts nothing');

  const url = (i) => `/api/main/suggestions/${turn.id}/${turn.suggestions[i].id}/start`;
  const taps = await Promise.all([post(url(0)), post(url(0))]);
  assert.deepEqual(taps.map((r) => r.status).sort(), [201, 409], 'a double tap starts one chat');
  assert.equal(runs.length, 2);
  assert.equal(runs[1].text, 'Check the battery log');
  assert.equal((await post(url(1))).body.sessionId, old.id);
  assert.equal(runs[2].text, 'Yes, add a door');
  assert.ok(main().turns.at(-1).suggestions.every((s) => s.startedChatId));
  assert.deepEqual(ctx.mainChat.state.watching.length, 2);
  assert.equal((await post(`/api/main/suggestions/${turn.id}/nope/start`)).status, 404);
});

test('a suggestion that cannot start can be tried again', async (t) => {
  const { ctx, runs, post, tool, main } = await setup(t);
  const { body: chat } = await post('/api/sessions', { projectId: 'drone', agent: 'fake' });
  await post('/api/main/plan');
  await tool(runs[0], 'suggest', { items: [{ title: 'Continue', chat: chat.id, text: 'Go on' }] });
  await runs[0].finish('Plan');
  ctx.runs.delete(chat.id);
  const turn = main().turns.at(-1);
  assert.equal((await post(`/api/main/suggestions/${turn.id}/${turn.suggestions[0].id}/start`)).status, 404);
  assert.equal(main().turns.at(-1).suggestions[0].startedAt, undefined);
});

test('it reports chats it started once they finish, unless the user stopped or opened them', async (t) => {
  const { ctx, runs, post, tool, main } = await setup(t);
  await post('/api/main');
  await post(`/api/sessions/${main().id}/turns`, { text: 'Start four' });
  for (const title of ['one', 'two', 'three', 'four']) await tool(runs[0], 'start_chat', { project: 'drone', title, text: title });
  await runs[0].finish('Started.');
  const [one, two, three, four] = main().turns.at(-1).chats.map((c) => c.id);
  clock(t, ctx, Date.now() + 1000);
  t.mock.timers.tick(10_000);
  assert.equal(runs.length, 5, 'still working');

  ctx.runs.load(four).checkIn = { id: 'c', runAt: Date.now() + 600 * MIN };
  await runs[4].finish('Render started');
  ctx.runs.cancel(two);
  await settle();
  await runs[3].finish('Three is done');
  const seen = ctx.runs.load(three);
  seen.seenAt = Date.now() + 1;
  ctx.runs.save(seen);
  t.mock.timers.tick(10);
  await runs[1].finish('One is done. Ship it?');
  t.mock.timers.tick(10_000);
  assert.equal(runs.length, 6, 'one report');
  assert.match(runs[5].prompt, /One is done\. Ship it\?/);
  assert.doesNotMatch(runs[5].prompt, /Three is done|Render started/);
  assert.deepEqual(main().turns.at(-2).main, { kind: 'report', finished: [one] });
  assert.deepEqual(ctx.mainChat.state.watching, [four], 'a chat with a check-in booked is not finished');
  await runs[5].finish('One is done.');
  t.mock.timers.tick(5 * MIN);
  assert.equal(runs.length, 6, 'reported once');
});

test('notes, the chat and unreported chats survive a restart', async (t) => {
  const first = await setup(t);
  await first.post('/api/main');
  await first.post(`/api/sessions/${first.main().id}/turns`, { text: 'Leave drone alone until January' });
  await first.tool(first.runs[0], 'save_notes', { text: 'Leave drone alone until January' });
  await first.tool(first.runs[0], 'start_chat', { project: 'drone', text: 'Go' });
  const id = first.main().id;
  first.ctx.mainChat.stopTimers();
  const second = await setup(t, { dataDir: first.dataDir });
  const { body } = await second.post('/api/main');
  assert.equal(body.session.id, id);
  assert.equal(body.status.notes, 'Leave drone alone until January');
  clock(t, second.ctx, Date.now() + 1000);
  t.mock.timers.tick(10_000);
  assert.match(second.runs[0].prompt, /interrupted[\s\S]*Your notes:\nLeave drone alone/);
});

test('the main chat stays put: no delete, handoff, goal or project change, and it is marked in the list', async (t) => {
  const { post, ctx, main } = await setup(t);
  assert.equal(ctx.store.listSessions().length, 0, 'made on first use');
  await post('/api/main');
  const url = `/api/sessions/${main().id}`;
  assert.equal((await post(url, undefined, 'DELETE')).status, 409);
  assert.equal((await post(url, { projectId: 'drone' }, 'PATCH')).status, 409);
  assert.equal((await post(`${url}/turns`, { text: 'x', goal: true })).status, 409);
  assert.equal(ctx.store.listSessions()[0].main, true);
});

test('old steps are dropped and very old turns move out of the chat before a plan', async (t) => {
  const { ctx, post, main } = await setup(t);
  await post('/api/main');
  const session = main();
  const turn = (id, days) => ({ id, role: 'agent', status: 'done', text: id, log: [{ type: 'tool' }], createdAt: Date.now() - days * 24 * 60 * MIN });
  session.turns = [turn('ancient', 61), turn('old', 3), turn('recent', 1)];
  ctx.runs.save(session);
  await post('/api/main/plan');
  assert.deepEqual(main().turns.slice(0, 2).map((t2) => [t2.id, t2.log.length]), [['old', 0], ['recent', 1]]);
  assert.match(fs.readFileSync(path.join(ctx.store.sessionDir(session.id), 'history.jsonl'), 'utf8'), /"ancient"/);
});

test('the main chat can be switched off, and a bad plan time is refused', async (t) => {
  const { post } = await setup(t, { mainChat: { enabled: false } });
  assert.equal((await post('/api/main')).status, 404);
  await assert.rejects(setup(t, { mainChat: { planTime: '7am' } }), /HH:MM/);
});

test('Claude gets read-only tools, its chat tools and no other MCP servers in the main chat only', () => {
  const args = buildClaudeArgs({ mcpConfigPath: 'mcp.json', mainChat: true });
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(!buildClaudeArgs({ mcpConfigPath: 'mcp.json' }).includes('--tools'));
});

test('the MCP server lists its tools and passes calls and refusals through', async (t) => {
  const { runs, post, main } = await setup(t);
  await post('/api/main/plan');
  assert.ok(main());
  const child = spawn(process.execPath, [runs[0].mainChat.mcpScript], {
    env: { ...process.env, SKETCHPAD_CHATS_URL: runs[0].mainChat.url, SKETCHPAD_CHATS_SECRET: runs[0].approval.secret },
  });
  t.after(() => child.kill());
  assert.equal(path.dirname(runs[0].mainChat.mcpScript), path.join(ROOT, 'server'));
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return JSON.parse((await lines.next()).value).result;
  };
  assert.deepEqual((await ask(1, 'tools/list')).tools.map((x) => x.name), TOOLS.map((x) => x.name));
  assert.match((await ask(2, 'tools/call', { name: 'list_projects' })).content[0].text, /drone/);
  const refused = await ask(3, 'tools/call', { name: 'start_chat', arguments: { project: 'drone', text: 'x' } });
  assert.equal(refused.isError, true);
});
