import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { buildClaudeArgs } from '../server/agents/claude.js';
import { groupByLead, heldReason, helperState, MAX_WAKES } from '../shared/helpers.js';

const GATHER = 30;
const until = async (check, what) => {
  for (let i = 0; i < 200; i += 1) {
    const value = check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
};
const quiet = () => new Promise((r) => setTimeout(r, GATHER * 4));
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** A server whose agents run until the test finishes them. */
async function setup(t, { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-helpers-')), droneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-drone-')) } = {}) {
  const runs = [];
  const adapter = {
    mainChat: true, canLead: () => true, imageMode: 'path', catalog: async () => [],
    start(input) {
      let end;
      const done = new Promise((resolve) => { end = resolve; });
      const run = { ...input, finish: async (text, isError = false) => {
        input.onEvent({ type: 'result', text, isError });
        end({ code: 0 });
        await new Promise((r) => setImmediate(r));
      } };
      input.onEvent({ type: 'session', agentSessionId: `agent-${runs.length}` });
      runs.push(run);
      return { cancel: () => end({ code: null, cancelled: true }), done };
    },
  };
  const config = loadConfig({ file: null, overrides: { dataDir, projectRoots: [], mainChat: { planTime: null }, helperGatherMs: GATHER, extraProjects: [{ name: 'drone', dir: droneDir }] } });
  const ctx = createServer({ config, adapters: { fake: { label: 'Fake', adapter }, other: { label: 'Other', adapter } }, webDist: path.join(dataDir, 'none') });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  const close = () => new Promise((resolve) => ctx.server.close(resolve));
  t.after(close);
  const base = `http://127.0.0.1:${ctx.server.address().port}`;
  const post = (url, body, method = 'POST') => fetch(base + url, { method, headers: { authorization: `Bearer ${ctx.auth.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  /** A tool call as the MCP server makes it. */
  const tool = async (run, name, args = {}) => {
    const res = await fetch(`${base}/internal/helpers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: run.approval.secret, tool: name, args }) });
    const body = await res.json();
    return { status: res.status, text: body.text ?? body.error };
  };
  const lead = ctx.store.createSession({ title: 'Lead', projectId: 'drone', agent: 'fake' }).id;
  const ask = (text, id = lead) => { ctx.runs.submit(id, { text }); return runs.at(-1); };
  const start = async (run, title, extra = {}) => {
    const { status, text } = await tool(run, 'start_helper', { title, text: `Do ${title}`, own_copy: false, ...extra });
    return { status, text, id: /helper (\S+?)\./.exec(text)?.[1], run: runs.at(-1) };
  };
  return { ctx, runs, post, tool, lead, ask, start, dataDir, droneDir, close, load: (id) => ctx.runs.load(id) };
}

test('a chat starts helpers, and is woken once with the results of those that finish together', async (t) => {
  const { ctx, runs, tool, lead, ask, start, load } = await setup(t);
  const first = ask('Split this in two');
  assert.match(first.prompt, /start_helper/);
  const a = await start(first, 'Paint', { agent: 'other' });
  const b = await start(first, 'Sound');
  assert.equal(a.status, 200, a.text);
  assert.match(a.run.prompt, /The agent in the user's chat "Lead" sent this[\s\S]*Do Paint[\s\S]*You are a helper/);
  assert.doesNotMatch(a.run.prompt, /start_helper/);
  assert.equal(a.run.helpers, null, 'helpers get no tools to start more');
  assert.equal(load(a.id).agent, 'other');
  assert.equal(ctx.store.listSessions().find((s) => s.id === a.id).leadId, lead);
  assert.deepEqual(load(lead).turns.at(-1).chats.map((c) => [c.title, c.action]), [['Paint', 'started'], ['Sound', 'started']]);

  await a.run.finish('Painted it red');
  await b.run.finish('Louder now');
  await quiet();
  assert.equal(runs.length, 3, 'the lead is still working, so it is not interrupted');
  await first.finish('Both started');
  const report = await until(() => runs[3], 'the report');
  assert.match(report.prompt, /The user did not send this[\s\S]*Painted it red[\s\S]*Louder now/);
  assert.equal(report.resumeId, 'agent-0');
  assert.equal(ctx.store.listSessions().filter((s) => s.unseen && s.leadId).length, 0, 'the lead reads them, so they leave To read');

  assert.equal((await tool(report, 'reply_to_helper', { helper: a.id, text: 'Make it blue' })).status, 200);
  await report.finish('Asked for blue');
  await runs.at(-1).finish('Blue');
  await until(() => runs[5], 'the second report');
  assert.match(runs[5].prompt, /Blue/);
  assert.doesNotMatch(runs[5].prompt, /Louder now/, 'each result is sent once');
  await runs[5].finish('All done');
  await quiet();
  assert.equal(runs.length, 6);
});

test('only five helpers are active at once, even when started together', async (t) => {
  const { ask, start } = await setup(t);
  const run = ask('Split this up');
  const results = await Promise.all(Array.from({ length: 7 }, (_, i) => start(run, `Job ${i}`)));
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200, 200, 409, 409]);
  assert.match(results[5].text, /limit/);
});

test('helpers cannot act as leads, and a chat reaches only its own helpers', async (t) => {
  const { ctx, ask, start, tool, post } = await setup(t);
  const run = ask('Split this up');
  const a = await start(run, 'Paint');
  assert.equal((await tool(a.run, 'start_helper', { title: 'x', text: 'y', own_copy: false })).status, 403);
  const stranger = ctx.store.createSession({ title: 'Stranger', projectId: 'drone', agent: 'fake' }).id;
  const other = ask('Hello', stranger);
  for (const name of ['read_helper', 'reply_to_helper', 'stop_helper']) assert.equal((await tool(other, name, { helper: a.id, text: 'x' })).status, 404, name);
  await post('/api/main', {});
  ctx.runs.submit(ctx.mainChat.state.sessionId, { text: 'Hi' });
  const main = ctx.runs.active.get(ctx.mainChat.state.sessionId);
  assert.equal((await tool({ approval: { secret: main.secret } }, 'list_helpers')).status, 403, 'the main chat has its own tools');
  await run.finish('ok');
  assert.equal((await tool(run, 'list_helpers')).status, 403, 'the secret ends with the run');
});

test('a turn the user did not send cannot begin delegating, but can carry on with it', async (t) => {
  const { ctx, runs, ask, start, lead } = await setup(t);
  await ask('Run a render').finish('Started');
  const checkIn = { id: 'c1', turnId: ctx.runs.load(lead).turns.at(-1).id, bookedAt: Date.now() };
  ctx.runs.submit(lead, { text: 'Check the render', checkIn });
  assert.equal((await start(runs.at(-1), 'Surprise')).status, 403);
  await runs.at(-1).finish('Fine');

  const request = ask('Split it: paint, then tidy');
  const a = await start(request, 'Paint');
  await request.finish('Started');
  await a.run.finish('Painted');
  const report = await until(() => runs[4], 'the report');
  assert.equal((await start(report, 'Tidy')).status, 200, 'the next step of the plan');
});

test('a stopped or failed lead is left alone until the user writes there', async (t) => {
  const { ctx, runs, ask, start, lead } = await setup(t);
  const run = ask('Split this up');
  const a = await start(run, 'Paint');
  ctx.runs.cancel(lead);
  await ctx.runs.idle(lead);
  await a.run.finish('Painted');
  await quiet();
  assert.equal(runs.length, 2);
  await ask('Carry on').finish('OK');
  await until(() => runs[3], 'the held result');
  assert.match(runs[3].prompt, /Painted/);
});

test('a helper the lead stops is not reported back, and one the user stops is', async (t) => {
  const { ctx, runs, ask, start, tool, load } = await setup(t);
  const run = ask('Split this up');
  const a = await start(run, 'Paint');
  const b = await start(run, 'Sound');
  assert.equal((await tool(run, 'stop_helper', { helper: a.id })).text, 'Stopped.');
  await ctx.runs.idle(a.id);
  assert.equal(load(a.id).turns.at(-1).status, 'cancelled');
  ctx.runs.cancel(b.id);
  await ctx.runs.idle(b.id);
  await run.finish('ok');
  const report = await until(() => runs[3], 'the report');
  assert.match(report.prompt, /Sound \(helper [^)]*\): stopped by the user/);
  assert.doesNotMatch(report.prompt, /Paint \(helper/);
});

test('a result that arrived while the server was down is sent after a restart', async (t) => {
  const first = await setup(t);
  const run = first.ask('Split this up');
  const a = await first.start(run, 'Paint');
  await run.finish('Started');
  await first.close();
  await first.ctx.runs.idle(a.id);
  // The restart cut the helper off mid-reply.
  const helper = first.ctx.store.getSession(a.id);
  helper.turns.at(-1).status = 'running';
  first.ctx.store.saveSession(helper);
  const second = await setup(t, { dataDir: first.dataDir, droneDir: first.droneDir });
  const report = await until(() => second.runs[0], 'the report');
  assert.match(report.prompt, /cut off by a server restart/);
});

test("a helper's own copy is a git worktree it works in, and the chat survives its removal", async (t) => {
  const { ctx, runs, ask, start, tool, load, droneDir, dataDir } = await setup(t);
  const run = ask('Split this up');
  const refused = await start(run, 'Paint', { own_copy: true });
  assert.equal(refused.status, 400);
  assert.match(refused.text, /no git commits/);

  git(droneDir, 'init', '-q');
  fs.writeFileSync(path.join(droneDir, 'a.txt'), 'one');
  git(droneDir, 'add', 'a.txt');
  git(droneDir, 'commit', '-qm', 'first');
  const a = await start(run, 'Paint the hull!', { own_copy: true });
  assert.equal(a.status, 200, a.text);
  const { dir, branch } = load(a.id).worktree;
  assert.ok(dir.startsWith(path.join(dataDir, 'worktrees', 'drone', 'paint-the-hull-')));
  assert.equal(a.run.cwd, dir);
  assert.equal(git(dir, 'branch', '--show-current'), branch);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one');
  assert.ok(a.run.prompt.includes(dir));
  await a.run.finish('Painted');
  await run.finish('ok');
  const report = await until(() => runs[2], 'the report');
  assert.ok(report.addDirs.includes(dir), 'the lead can work in it to merge');
  assert.ok(report.prompt.includes(branch));

  git(droneDir, 'worktree', 'remove', dir);
  await tool(report, 'reply_to_helper', { helper: a.id, text: 'One more thing' });
  assert.equal(runs[3].cwd, path.resolve(droneDir));
  assert.equal(runs[3].resumeId, null);
  assert.match(runs[3].prompt, /own copy of the project is gone/);
  assert.equal(load(a.id).worktree, undefined);
});

test('the main chat hears about a lead once its helpers are done, and deleting a lead frees them', async (t) => {
  const { ctx, runs, ask, start, lead, post, load } = await setup(t);
  const run = ask('Split this up');
  const a = await start(run, 'Paint');
  await run.finish('Started');
  assert.equal(ctx.helpers.outstanding(lead), true);
  await a.run.finish('Painted');
  assert.equal(ctx.helpers.outstanding(lead), true, 'the lead has not had it yet');
  const report = await until(() => runs[2], 'the report');
  await report.finish('All done');
  assert.equal(ctx.helpers.outstanding(lead), false);
  assert.equal((await post(`/api/sessions/${lead}`, undefined, 'DELETE')).status, 204);
  assert.equal(load(a.id).lead, undefined);
});

test('a lead is held after many wake-ups in a row without the user', () => {
  const wake = [{ role: 'user', helperReport: {} }, { role: 'agent', status: 'done' }];
  const turns = [{ role: 'user', text: 'go' }, { role: 'agent', status: 'done' }, ...Array(MAX_WAKES).fill(wake).flat()];
  assert.equal(heldReason({ turns }), 'limit');
  assert.equal(heldReason({ turns: turns.slice(0, -2) }), null);
  assert.equal(heldReason({ turns: [...turns, { role: 'user', text: 'more' }, { role: 'agent', status: 'done' }] }), null);
});

test('chat lists put helpers under their lead when it is in the same list', () => {
  const list = [{ id: 'a' }, { id: 'h1', leadId: 'b' }, { id: 'b' }, { id: 'h2', leadId: 'gone' }, { id: 'h3', leadId: 'b' }];
  assert.deepEqual(groupByLead(list).map((g) => [g.session.id, g.helpers.map((h) => h.id)]), [['a', []], ['b', ['h1', 'h3']], ['h2', []]]);
  assert.equal(helperState({ running: true }, true), 'asking');
  assert.equal(helperState({ lastStatus: 'done', checkInAt: 5 }), 'waiting');
  assert.equal(helperState({ lastStatus: 'done' }), 'finished');
});

test('Claude may use the helper tools without asking', () => {
  assert.ok(buildClaudeArgs({ helpers: true }).join(' ').includes('--allowedTools mcp__sketchpad-helpers'));
  assert.ok(!buildClaudeArgs({}).includes('--allowedTools'));
});
