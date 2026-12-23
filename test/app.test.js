import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import WebSocket from 'ws';
import { createAntigravityAdapter, parseAntigravityLine } from '../server/agents/antigravity.js';
import { createServer } from '../server/app.js';
import { Uploads } from '../server/uploads.js';
import { DEFAULTS, loadConfig, ROOT } from '../server/config.js';
import { chatRef } from '../shared/chat-ref.js';

export const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let ctx, base, headers;

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-app-'));
  const config = loadConfig({
    file: null,
    overrides: {
      dataDir,
      projectRoots: [],
      agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true, delayMs: 30 } },
      approvalTimeoutSec: 5,
    },
  });
  ctx = createServer({
    config,
    webDist: path.join(dataDir, 'no-web'),
    screenshot: async (p) => fs.writeFileSync(p, Buffer.from(PNG_1PX.split(',')[1], 'base64')),
  });
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
  headers = { authorization: `Bearer ${ctx.auth.token}`, 'content-type': 'application/json' };
});

after(() => new Promise((r) => ctx.server.close(r)));

const api = (p, opts = {}) => fetch(base + p, { headers, ...opts });
const json = async (p, opts) => (await api(p, opts)).json();

function openWs() {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { authorization: headers.authorization } });
  const messages = [];
  ws.on('message', (d) => messages.push(JSON.parse(d)));
  const waitFor = async (pred, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = messages.find(pred);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('timed out waiting for ws message');
  };
  return new Promise((resolve, reject) => {
    ws.on('open', () => resolve({ ws, messages, waitFor }));
    ws.on('error', reject);
  });
}

test('API needs pairing; PIN sets a cookie that works', async () => {
  assert.equal((await fetch(base + '/api/sessions')).status, 401);
  assert.equal((await fetch(base + '/api/pair', { method: 'POST', headers, body: '{"pin":"000000x"}' })).status, 401);
  // No route hands out PINs over HTTP, even to loopback (a DNS-rebinding page would look local).
  const minted = await fetch(base + '/api/pin', { method: 'POST' });
  assert.ok(!(await minted.text()).includes('"pin"'), 'PINs are only issued by npm run pin');
  assert.equal((await fetch(`${base}/pair?token=${ctx.auth.token}`)).headers.get('set-cookie'), null, 'an address does not pair a device');
  const pin = ctx.auth.newPin();
  const res = await fetch(base + '/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(base + '/api/sessions', { headers: { cookie } })).status, 200);
});

test('opening auth on this PC issues a cookie without using up the tablet PIN', async () => {
  const pin = ctx.auth.newPin();
  const res = await fetch(base + '/api/auth');
  assert.deepEqual(await res.json(), { authed: true });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const cookie = res.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(base + '/api/sessions', { headers: { cookie } })).status, 200);
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.close();
  assert.equal(ctx.auth.tryPin(pin), ctx.auth.token, 'tablet PIN still works');
});

test('a remote browser gets the PIN screen and cannot access the API without pairing', async () => {
  const config = loadConfig({ file: null, overrides: {
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sp-remote-')), projectRoots: [],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } },
  } });
  const remote = createServer({ config, localBrowser: () => false });
  await new Promise((resolve) => remote.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${remote.server.address().port}`;
  try {
    const auth = await fetch(url + '/api/auth');
    assert.deepEqual(await auth.json(), { authed: false });
    assert.equal(auth.headers.get('set-cookie'), null);
    assert.equal((await fetch(url + '/api/sessions')).status, 401);
  } finally { await new Promise((resolve) => remote.server.close(resolve)); }
});

test('websocket rejects unpaired clients', async () => {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  await new Promise((resolve) => ws.on('error', resolve));
});

test('sketch round trip: submit, live events, reply with image, resume on revision', async () => {
  const { ws, waitFor } = await openWs();
  const cfg = await json('/api/config');
  assert.deepEqual(cfg.agents.map((a) => a.id), ['echo']);
  assert.equal(cfg.projects[0].id, 'scratch');

  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const res = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'a box', image: PNG_1PX }) });
  assert.equal(res.status, 201);
  const { turn } = await res.json();

  await waitFor((m) => m.type === 'run.event' && m.turnId === turn.id && m.event.type === 'tool');
  const done = await waitFor((m) => m.type === 'session' && m.session.turns.at(-1)?.status === 'done');
  const reply = done.session.turns.at(-1);
  assert.equal(reply.text, 'Echo: a box');
  assert.equal(reply.images.length, 1);
  const img = await api(`/api/sessions/${s.id}/files/${reply.images[0]}`);
  assert.equal(img.headers.get('content-type'), 'image/png');

  // Revision resumes the same agent conversation.
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'bigger' }) });
  await ctx.runs.idle(s.id);
  const after = await json(`/api/sessions/${s.id}`);
  assert.equal(after.turns.length, 4);
  assert.equal(after.turns[3].text, 'Echo: bigger [resumed]');
  ws.close();
});

test('a failed final write keeps the server running and commits the completed reply on retry', async (t) => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const saveSession = ctx.store.saveSession.bind(ctx.store);
  let failSave;
  const failedSave = new Promise((resolve) => { failSave = resolve; });
  let finalAttempts = 0;
  t.mock.method(ctx.store, 'saveSession', (session) => {
    if (s.id === session.id && session.turns.at(-1)?.status === 'done' && ++finalAttempts === 1) {
      failSave();
      throw Object.assign(new Error('destination locked'), { code: 'EPERM' });
    }
    return saveSession(session);
  });

  const submit = () => api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'save this reply' }) });
  assert.equal((await submit()).status, 201);
  await failedSave;
  assert.equal(ctx.store.getSession(s.id).turns.at(-1).status, 'running');
  assert.equal((await json('/api/health')).ok, true);
  assert.equal((await json(`/api/sessions/${s.id}`)).turns.at(-1).text, 'Echo: save this reply');
  assert.equal((await submit()).status, 409);
  await ctx.runs.idle(s.id);
  assert.equal(finalAttempts, 2);
  assert.equal(ctx.store.getSession(s.id).turns.at(-1).text, 'Echo: save this reply');
});

test('model and effort: offered in config, recorded on the turn, passed to the agent, validated', async () => {
  const cfg = await json('/api/config');
  assert.deepEqual(cfg.agents[0].models.map((m) => m.id), ['', 'echo-small']);
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  const bad = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'x', model: 'echo-small', effort: 'max' }) });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /not available for Echo small/);
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'x', model: 'echo-small', effort: 'high' }) });
  await ctx.runs.idle(s.id);
  const turn = (await json(`/api/sessions/${s.id}`)).turns.at(-1);
  assert.equal(turn.model, 'echo-small');
  assert.equal(turn.effort, 'high');
  assert.equal(turn.text, 'Echo: x {echo-small high}');
});

test('handing off sends the existing chat ID and optional prompt, then replies resume the selected harness', async (t) => {
  const calls = [];
  ctx.runs.adapters.receiver = {
    label: 'Receiver',
    adapter: {
      catalog: async () => [{ id: 'receiver-small', label: 'Receiver small', efforts: ['high'] }],
      start({ prompt, text, model, effort, resumeId, onEvent }) {
        calls.push({ prompt, text, model, effort, resumeId });
        onEvent({ type: 'session', agentSessionId: 'receiver-conversation' });
        onEvent({ type: 'usage', used: 100 });
        onEvent({ type: 'result', text: 'Received' });
        return { cancel() {}, done: Promise.resolve({ code: 0 }) };
      },
    },
  };
  t.after(() => delete ctx.runs.adapters.receiver);
  const session = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  const post = (action, body) => api(`/api/sessions/${session.id}/${action}`, {
    method: 'POST', body: JSON.stringify({ fromTurnId: ctx.store.getSession(session.id).turns.at(-1)?.id, ...body }),
  });
  const options = { agent: 'receiver', model: 'receiver-small', effort: 'high' };
  assert.equal((await post('handoff', options)).status, 409);
  const echo = ctx.runs.adapters.echo.adapter;
  const start = echo.start;
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  echo.start = (input) => {
    const run = start(input);
    return { ...run, done: run.done.then(async (result) => { await hold; return result; }) };
  };
  ctx.runs.submit(session.id, { text: 'Remember the measurements' });
  echo.start = start;
  try {
    assert.equal((await post('handoff', options)).status, 409);
  } finally {
    release();
  }
  await ctx.runs.idle(session.id);
  const before = ctx.store.getSession(session.id);
  assert.equal((await post('handoff', { ...options, model: 'echo-small' })).status, 400);
  assert.equal((await post('handoff', { ...options, text: {} })).status, 400);
  assert.deepEqual(ctx.store.getSession(session.id), before);

  const response = await post('handoff', { ...options, text: '  Check the measurements  ' });
  assert.equal(response.status, 201);
  const { userTurn, turn } = await response.json();
  assert.deepEqual(userTurn.handoff, { fromAgent: 'echo', toAgent: 'receiver' });
  assert.equal(turn.agent, 'receiver');
  assert.deepEqual([calls[0].text, calls[0].model, calls[0].effort, calls[0].resumeId],
    ['Check the measurements', 'receiver-small', 'high', null]);
  assert.ok(calls[0].prompt.includes(session.id));
  assert.ok(calls[0].prompt.includes(path.join(ctx.store.sessionDir(session.id), 'session.json')));
  assert.ok(calls[0].prompt.includes(before.agentSessions['echo:scratch']));
  assert.match(calls[0].prompt, /Instruction: Check the measurements/);
  await ctx.runs.idle(session.id);
  const after = ctx.store.getSession(session.id);
  assert.deepEqual(after.turns.slice(0, 2), before.turns);
  assert.equal(after.agent, 'receiver');
  assert.equal(after.turns.at(-1).context.window, null);
  assert.equal(after.agentSessions['receiver:scratch'], 'receiver-conversation');
  assert.equal((await post('handoff', { ...options, fromTurnId: before.turns.at(-1).id })).status, 409);
  assert.deepEqual(ctx.store.getSession(session.id), after);

  assert.equal((await post('turns', { text: 'Keep going' })).status, 201);
  await ctx.runs.idle(session.id);
  assert.equal(calls[1].resumeId, 'receiver-conversation');

  // A held queue follows the chat to the new harness using its chosen options.
  const held = ctx.store.getSession(session.id);
  held.queue = [{ id: 'held', text: 'Send the results', files: [], model: 'receiver-small', effort: 'high' }];
  ctx.store.saveSession(held);
  assert.equal((await post('handoff', { agent: 'echo', model: 'echo-small', effort: 'low' })).status, 201);
  await ctx.runs.idle(session.id);
  const returned = ctx.store.getSession(session.id);
  assert.equal(returned.agentSessions['echo:scratch'], before.agentSessions['echo:scratch']);
  assert.equal(returned.turns.at(-4).text, '');
  assert.match(returned.turns.at(-3).text, /\[resumed\] \{echo-small low\}/);
  assert.equal(returned.turns.at(-1).text, 'Echo: Send the results [resumed] {echo-small low}');

  assert.equal((await post('handoff', options)).status, 201);
  await ctx.runs.idle(session.id);
  assert.equal(calls[2].resumeId, 'receiver-conversation');
  assert.match(calls[2].prompt, /Instruction: Review the chat and continue any unfinished work/);

  // A fresh handoff to the same harness drops its saved session and points at the chat history instead.
  assert.equal((await post('turns', { text: 'Keep going' })).status, 201);
  await ctx.runs.idle(session.id);
  const freshResponse = await post('handoff', { ...options, fresh: true, text: 'Carry on lean' });
  assert.equal(freshResponse.status, 201);
  assert.deepEqual((await freshResponse.json()).userTurn.handoff, { fromAgent: 'receiver', toAgent: 'receiver', fresh: true });
  assert.equal(calls.at(-1).resumeId, null);
  assert.match(calls.at(-1).prompt, /The user started a fresh receiver session for Sketchpad chat/);
  assert.ok(calls.at(-1).prompt.includes(path.join(ctx.store.sessionDir(session.id), 'session.json')));
  assert.ok(calls.at(-1).prompt.includes('Previous harness session ID: receiver-conversation'));
  await ctx.runs.idle(session.id);
  assert.equal((await post('turns', { text: 'Next step' })).status, 201);
  await ctx.runs.idle(session.id);
  // The receiver fixture always reports the same ID, so the fresh run's ID is saved again and resumed.
  assert.equal(calls.at(-1).resumeId, 'receiver-conversation');
  assert.equal(ctx.store.getSession(session.id).agentSessions['echo:scratch'], before.agentSessions['echo:scratch']);
});

test('fresh only applies to a handoff', async () => {
  const session = ctx.store.createSession({ title: 'Fresh guard', projectId: 'scratch', agent: 'echo' });
  assert.throws(() => ctx.runs.submit(session.id, { text: 'hi', fresh: true }), /fresh session starts with a handoff/);
});

test('a fresh handoff clears the saved session even if the new run never reports one', async () => {
  const session = ctx.store.createSession({ title: 'Fresh drop', projectId: 'scratch', agent: 'echo' });
  ctx.runs.submit(session.id, { text: 'Start' });
  await ctx.runs.idle(session.id);
  const old = ctx.store.getSession(session.id).agentSessions['echo:scratch'];
  assert.ok(old);
  const echo = ctx.runs.adapters.echo.adapter;
  const start = echo.start;
  let seen;
  echo.start = ({ resumeId, onEvent }) => {
    seen = resumeId;
    onEvent({ type: 'result', text: 'No session event' });
    return { cancel() {}, done: Promise.resolve({ code: 0 }) };
  };
  try {
    ctx.runs.submit(session.id, { handoffAgent: 'echo', fresh: true });
    await ctx.runs.idle(session.id);
  } finally {
    echo.start = start;
  }
  assert.equal(seen, null);
  assert.equal(ctx.store.getSession(session.id).agentSessions['echo:scratch'], undefined);
});

test('rejects non-PNG images and empty submissions', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  const bad = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ image: 'data:image/png;base64,AAAA' }) });
  assert.equal(bad.status, 400);
  const empty = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: '  ' }) });
  assert.equal(empty.status, 400);
});

test('approval request reaches the tablet and the answer reaches the agent', async () => {
  const { ws, waitFor } = await openWs();
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'run it [approval]' }) });
  const req = await waitFor((m) => m.type === 'approval.request');
  assert.equal(req.approval.detail, 'echo approved');
  assert.equal(req.approval.sessionId, s.id);
  assert.equal((await api(`/api/approvals/${req.approval.id}`, { method: 'POST', body: '{"allow":true}' })).status, 200);
  await ctx.runs.idle(s.id);
  assert.equal((await json(`/api/sessions/${s.id}`)).turns.at(-1).text, 'Echo (approved): run it [approval]');
  ws.close();
});

test('plain HTTP mode offers no Always allow, since it has no page to remove rules on', async () => {
  const { ws, waitFor } = await openWs();
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'first [approval]' }) });
  const req = await waitFor((m) => m.type === 'approval.request' && m.approval.sessionId === s.id);
  assert.equal(req.approval.always, null);
  assert.equal((await api(`/api/approvals/${req.approval.id}`, { method: 'POST',
    body: JSON.stringify({ allow: true, always: true }) })).status, 200);
  await ctx.runs.idle(s.id);
  assert.deepEqual(await json(`/api/approval-rules?projectId=${encodeURIComponent(req.approval.projectId)}`), []);
  ws.close();
});

test('Antigravity forwards approval to the tablet and resumes the same conversation', async (t) => {
  const fixture = path.join(ROOT, 'test', 'fixtures', 'antigravity-acp.cjs');
  const script = path.join(ctx.store.dataDir, 'scratch', 'acp');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(fixture, script);
  ctx.runs.adapters.antigravity = { label: 'Antigravity', adapter: createAntigravityAdapter({
    command: process.execPath, mode: DEFAULTS.agents.antigravity.mode, models: [{ id: 'gemini-4-neon-medium', label: 'Neon (Medium)' }],
  }) };
  const { ws, waitFor } = await openWs();
  t.after(() => {
    ws.close();
    delete ctx.runs.adapters.antigravity;
    fs.rmSync(script, { force: true });
  });
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'antigravity' }) });
  let conversationId;
  for (const answer of [true, false, 'stop']) {
    const res = await api(`/api/sessions/${s.id}/turns`, { method: 'POST',
      body: JSON.stringify({ text: 'Test approval', model: 'gemini-4-neon-medium' }) });
    assert.equal(res.status, 201);
    const { turn } = await res.json();
    const { approval } = await waitFor((m) => m.type === 'approval.request' && m.approval.turnId === turn.id);
    assert.equal(approval.agent, 'antigravity');
    assert.equal(approval.toolName, 'run_command');
    assert.equal(approval.always, null, 'no Always allow in plain HTTP mode');
    assert.equal(approval.input.CommandLine, `echo ${'a'.repeat(450)} the end`);
    assert.ok(approval.detail.includes(`echo ${'a'.repeat(450)} the end`));
    assert.equal(ctx.runs.isRunning(s.id), true);
    if (answer === 'stop') {
      assert.equal((await api(`/api/sessions/${s.id}/cancel`, { method: 'POST' })).status, 200);
    } else {
      assert.equal((await api(`/api/approvals/${approval.id}`, { method: 'POST', body: JSON.stringify({ allow: answer }) })).status, 200);
    }
    await ctx.runs.idle(s.id);
    const saved = await json(`/api/sessions/${s.id}`);
    conversationId ??= saved.agentSessions['antigravity:scratch'];
    assert.match(conversationId, /^test-antigravity-\d+$/);
    assert.equal(saved.agentSessions['antigravity:scratch'], conversationId);
    assert.equal(saved.turns.at(-1).status, answer === 'stop' ? 'cancelled' : answer ? 'done' : 'error');
    assert.match(saved.turns.at(-1).text, answer === 'stop' ? /Stopped/ : answer ? /^Approved once\.$/ : /tool request was denied/);
    assert.equal((await json('/api/approvals')).length, 0);
  }
});

test('approval MCP server speaks MCP and relays the decision', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  const secret = ctx.approvals.registerRun({ sessionId: s.id, turnId: 't', agent: 'claude' });
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'approval-mcp.js')], {
    env: { ...process.env, SKETCHPAD_APPROVAL_URL: `${base}/internal/approval`, SKETCHPAD_APPROVAL_SECRET: secret },
  });
  const replies = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    replies.set(m.id, m);
  });
  const call = async (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    while (!replies.has(id)) await new Promise((r) => setTimeout(r, 10));
    return replies.get(id);
  };
  ctx.approvals.once('request', (r) => setTimeout(() => ctx.approvals.resolve(r.id, false), 20));
  try {
    assert.equal((await call(1, 'initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'sketchpad-approval');
    assert.equal((await call(2, 'tools/list')).result.tools[0].name, 'approve');
    const r = await call(3, 'tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'ls' } } });
    const decision = JSON.parse(r.result.content[0].text);
    assert.equal(decision.behavior, 'deny');
    assert.equal(decision.message, 'Denied on tablet');

    ctx.approvals.once('request', (r2) => ctx.approvals.resolve(r2.id, true));
    const ok = JSON.parse((await call(4, 'tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'ls' } } })).result.content[0].text);
    assert.deepEqual(ok, { behavior: 'allow', updatedInput: { command: 'ls' } });
  } finally {
    child.kill();
    ctx.approvals.unregisterRun(secret);
  }
});

test('cancel stops a run', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'slow' }) });
  assert.equal((await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'again' }) })).status, 409);
  assert.deepEqual(await json(`/api/sessions/${s.id}/cancel`, { method: 'POST' }), { cancelled: true });
  await ctx.runs.idle(s.id);
  assert.equal((await json(`/api/sessions/${s.id}`)).turns.at(-1).status, 'cancelled');
});

test('desktop screenshot lands in session files', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'echo' }) });
  const { file } = await json(`/api/sessions/${s.id}/screenshot`, { method: 'POST' });
  assert.match(file, /^desktop-.*\.png$/);
  assert.equal((await api(`/api/sessions/${s.id}/files/${file}`)).status, 200);
});

test('a finished reply is unseen until the session is marked seen; renaming a session works', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const listed = async () => (await json('/api/sessions')).find((x) => x.id === s.id);
  assert.equal((await listed()).unseen, false);
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'hello' }) });
  await ctx.runs.idle(s.id);
  assert.equal((await listed()).unseen, true);
  const before = (await listed()).updatedAt;
  assert.equal((await (await api(`/api/sessions/${s.id}/seen`, { method: 'POST' })).json()).unseen, false);
  const after = await listed();
  assert.equal(after.unseen, false);
  assert.equal(after.updatedAt, before);
  await api(`/api/sessions/${s.id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Renamed task' }) });
  assert.equal((await listed()).title, 'Renamed task');
});

test('flagging a chat is saved, listed, and does not reorder recent activity', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const listed = async () => (await json('/api/sessions')).find((x) => x.id === s.id);
  assert.equal((await listed()).flagged, false);
  const before = (await listed()).updatedAt;
  const flag = (flagged) => api(`/api/sessions/${s.id}`, { method: 'PATCH', body: JSON.stringify({ flagged }) });
  assert.equal((await flag(true)).status, 200);
  const flagged = await listed();
  assert.equal(flagged.flagged, true);
  assert.equal(flagged.updatedAt, before);
  assert.equal(ctx.store.getSession(s.id).flagged, true);
  assert.equal((await flag('yes')).status, 400);
  await flag(false);
  assert.equal((await listed()).flagged, false);
  assert.equal('flagged' in ctx.store.getSession(s.id), false);
});

test('uploaded files are saved, listed on the turn, passed to the agent, and served safely', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const data = 'data:text/html;base64,' + Buffer.from('<script>1</script>').toString('base64');
  const res = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ attachments: [{ name: 'shot.html', data }] }) });
  assert.equal(res.status, 201);
  const { userTurn } = await res.json();
  assert.equal(userTurn.files[0].name, 'shot.html');
  await ctx.runs.idle(s.id);
  const file = await api(`/api/sessions/${s.id}/files/${userTurn.files[0].file}`);
  assert.equal(file.headers.get('content-disposition'), 'attachment');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  const bad = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ attachments: [{ name: 'x', data: 'nope' }] }) });
  assert.equal(bad.status, 400);
});

test('a large file streams in on its own, then moves into the chat with its message', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  // Bigger than the 25 MB a message can carry inline.
  const clip = Buffer.alloc(30 * 1024 * 1024, 7);
  const upload = (body) => api('/api/uploads', { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body });
  const send = (action, attachments) => api(`/api/sessions/${s.id}/${action}`, { method: 'POST', body: JSON.stringify({ attachments }) });
  const staged = () => fs.readdirSync(path.join(ctx.store.dataDir, 'uploads'));

  assert.equal((await upload(Buffer.alloc(0))).status, 400);
  assert.deepEqual(staged(), [], 'a failed upload leaves nothing behind');
  const first = await (await upload(clip)).json();
  const second = await (await upload(Buffer.from('second'))).json();
  const item = { name: 'holiday.MP4', upload: first.upload };
  assert.equal((await send('turns', [item, item])).status, 400);
  for (const bad of ['missing', '../sessions', 7]) assert.equal((await send('turns', [{ name: 'x.mp4', upload: bad }])).status, 404);

  const res = await send('turns', [item]);
  assert.equal(res.status, 201);
  const [file] = (await res.json()).userTurn.files;
  assert.equal(file.name, 'holiday.MP4');
  assert.match(file.file, /^upload-[a-z0-9-]+\.mp4$/);
  assert.equal(fs.statSync(ctx.store.filePath(s.id, file.file)).size, clip.length);
  assert.equal((await send('queue', [{ name: 'next.webm', upload: second.upload }])).status, 201);
  assert.deepEqual(staged(), []);
  await ctx.runs.idle(s.id);
  assert.equal((await send('queue', [item])).status, 404, 'an upload is sent once');
});

test('uploads nobody sent are removed after a day', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-uploads-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const dir = path.join(dataDir, 'uploads');
  fs.mkdirSync(dir);
  for (const [name, hours] of [['old', 25], ['recent', 23]]) {
    const at = new Date(Date.now() - hours * 3600_000);
    fs.writeFileSync(path.join(dir, name), 'x');
    fs.utimesSync(path.join(dir, name), at, at);
  }
  new Uploads(dataDir);
  assert.deepEqual(fs.readdirSync(dir), ['recent']);
});

test('a pasted chat reference gives the agent that chat\'s title and history path', async (t) => {
  const calls = [];
  ctx.runs.adapters.receiver = {
    label: 'Receiver',
    adapter: {
      catalog: async () => [],
      start({ prompt, onEvent }) {
        calls.push(prompt);
        onEvent({ type: 'result', text: 'ok' });
        return { cancel() {}, done: Promise.resolve({ code: 0 }) };
      },
    },
  };
  t.after(() => delete ctx.runs.adapters.receiver);
  const other = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  await api(`/api/sessions/${other.id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Bracket fit' }) });
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'receiver' }) });
  const text = `See ${chatRef(other)} and ${chatRef(s)}, also zzzzzzzz-0000aaaa`;
  assert.equal((await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text }) })).status, 201);
  await ctx.runs.idle(s.id);
  const historyPath = path.join(ctx.store.sessionDir(other.id), 'session.json');
  assert.ok(calls[0].includes(`- ${other.id} (`), 'lists the referenced chat');
  assert.ok(calls[0].includes('"Bracket fit"'));
  assert.ok(calls[0].includes(historyPath));
  assert.ok(!calls[0].includes(`- ${s.id} (`), 'does not list the chat itself');
  assert.ok(!calls[0].includes('- zzzzzzzz-0000aaaa'), 'skips IDs with no saved chat');
});

test('a malformed cookie from an unpaired device is refused and the server stays up', async () => {
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: 'other=%E0%A4%A' } });
  const status = await new Promise((resolve) => {
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.once('error', (error) => resolve(error.message));
  });
  assert.equal(status, 401);
  assert.equal((await api('/api/health')).status, 200);
});

test('bad cookies and malformed websocket frames from a paired device do not stop the server', async (t) => {
  const cookie = 'other=%E0%A4%A';
  assert.equal((await fetch(base + '/api/sessions', { headers: { ...headers, cookie } })).status, 200);
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { authorization: headers.authorization, cookie } });
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const closed = new Promise((resolve) => ws.once('close', resolve));
  ws._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff])); // reserved bits set, unknown opcode
  await closed;
  assert.equal((await api('/api/health')).status, 200);
});

test('a connection that breaks while being refused does not stop the server', () => {
  const socket = new PassThrough();
  socket.write = () => { socket.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); return false; };
  ctx.server.emit('upgrade', { url: '/ws', headers: {}, socket }, socket, Buffer.alloc(0));
  assert.equal(socket.destroyed, true);
});

test('queued messages wait for the running agent, then send in order; removal works', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const post = (text) => api(`/api/sessions/${s.id}/queue`, { method: 'POST', body: JSON.stringify({ text }) });
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'first' }) });
  const a = await (await post('second')).json();
  assert.equal(a.started, false);
  const b = await (await post('third')).json();
  const drop = await (await post('dropped')).json();
  const removed = await api(`/api/sessions/${s.id}/queue/${drop.queue[2].id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  assert.equal(b.queue.length, 2);
  // Drain: wait until all queued messages have run.
  const end = Date.now() + 8000;
  while (Date.now() < end && (ctx.runs.isRunning(s.id) || ctx.store.getSession(s.id).queue.length)) await new Promise((r) => setTimeout(r, 20));
  await ctx.runs.idle(s.id);
  const texts = ctx.store.getSession(s.id).turns.filter((t) => t.role === 'user').map((t) => t.text);
  assert.deepEqual(texts, ['first', 'second', 'third']);
  assert.equal((await post('now')).status, 201);
  await ctx.runs.idle(s.id);
});

test('a queued message survives a locked chat file and is sent once the file is free', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = ctx.store.createSession({ projectId: 'scratch', agent: 'echo' });
  ctx.runs.submit(s.id, { text: 'first' });
  ctx.runs.enqueue(s.id, { text: 'second' });
  const save = ctx.store.saveSession.bind(ctx.store);
  let failures = 0;
  t.mock.method(ctx.store, 'saveSession', (session, options) => {
    if (session.id === s.id && session.turns.length === 4 && failures === 0) {
      failures += 1;
      assert.deepEqual(ctx.store.getSession(s.id).queue.map((item) => item.text), ['second'], 'still queued on disk');
      throw Object.assign(new Error('locked'), { code: 'EPERM' });
    }
    return save(session, options);
  });
  const end = Date.now() + 5000;
  while (Date.now() < end && ctx.store.getSession(s.id).turns.at(-1).text !== 'Echo: second [resumed]') await new Promise((r) => setTimeout(r, 20));
  assert.equal(failures, 1);
  const done = ctx.store.getSession(s.id);
  assert.deepEqual(done.turns.filter((turn) => turn.role === 'user').map((turn) => turn.text), ['first', 'second']);
  assert.deepEqual(done.queue, []);
});

test('files are served from a data folder inside a dot-folder', async () => {
  const dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-dot-')), '.worktrees', 'data');
  const webDist = path.join(dataDir, 'dist');
  fs.mkdirSync(webDist, { recursive: true });
  fs.writeFileSync(path.join(webDist, 'index.html'), '<title>Sketchpad</title>');
  const config = loadConfig({ file: null, overrides: { dataDir, projectRoots: [],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } } } });
  const dotted = createServer({ config, webDist });
  await new Promise((r) => dotted.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${dotted.server.address().port}`;
  const auth = { authorization: `Bearer ${dotted.auth.token}` };
  try {
    assert.equal((await fetch(url)).status, 200);
    const s = dotted.store.createSession({ projectId: 'scratch', agent: 'echo' });
    const name = dotted.store.saveImage(s.id, Buffer.from('png'));
    assert.equal((await fetch(`${url}/api/sessions/${s.id}/files/${name}`, { headers: auth })).status, 200);
  } finally { await new Promise((r) => dotted.server.close(r)); }
});

test('stopping the agent sends the queued message, and later messages go behind held ones', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const post = (text) => api(`/api/sessions/${s.id}/queue`, { method: 'POST', body: JSON.stringify({ text }) });
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'long job' }) });
  await post('after stop');
  await api(`/api/sessions/${s.id}/cancel`, { method: 'POST' });
  const end = Date.now() + 8000;
  while (Date.now() < end && (ctx.runs.isRunning(s.id) || ctx.store.getSession(s.id).queue.length)) await new Promise((r) => setTimeout(r, 20));
  await ctx.runs.idle(s.id);
  const turns = ctx.store.getSession(s.id).turns;
  assert.deepEqual(turns.filter((t) => t.role === 'user').map((t) => t.text), ['long job', 'after stop']);
  assert.equal(turns.filter((t) => t.role === 'agent')[0].status, 'cancelled');

  // A failed run holds the queue; a new message must not jump ahead of held ones.
  const held = ctx.store.getSession(s.id);
  held.queue = [{ id: 'held-1', text: 'held first', files: [], model: '', effort: '', createdAt: 1 }];
  ctx.runs.save(held, { touch: false });
  await post('newer');
  await ctx.runs.idle(s.id);
  while (ctx.store.getSession(s.id).queue.length) await new Promise((r) => setTimeout(r, 20));
  await ctx.runs.idle(s.id);
  assert.deepEqual(ctx.store.getSession(s.id).turns.filter((t) => t.role === 'user').map((t) => t.text).slice(2), ['held first', 'newer']);
});

test('context usage reported during a run is saved on the turn and listed with the session', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'usage' }) });
  await ctx.runs.idle(s.id);
  const expected = { used: 50000, window: 200000 };
  assert.deepEqual((await json(`/api/sessions/${s.id}`)).turns.at(-1).context, expected);
  assert.deepEqual((await json('/api/sessions')).find((x) => x.id === s.id).context, expected);
});

test('a reply keeps every result the agent printed, not just the first', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: '[notice]' }) });
  await ctx.runs.idle(s.id);
  const turn = (await json(`/api/sessions/${s.id}`)).turns.at(-1);
  assert.equal(turn.status, 'done');
  assert.equal(turn.text, 'The old background job stopped.\n\nEcho: [notice]');
});

test('Antigravity runs with no reply show an error and hold queued instructions', async (t) => {
  let finish;
  ctx.runs.adapters.antigravity = { adapter: {
    start({ text, onEvent, outboxDir }) {
      const result = { status: 'SUCCESS', response: '' };
      if (text === 'blocked') result.denied_actions = [{ action: 'command', display_name: 'Bash' }];
      if (text === 'image') fs.writeFileSync(path.join(outboxDir, 'reply.png'), Buffer.from(PNG_1PX.split(',')[1], 'base64'));
      const done = new Promise((resolve) => {
        finish = () => {
          for (const event of parseAntigravityLine({ event: 'result', result })) onEvent(event);
          resolve({ code: 0 });
        };
      });
      return { done };
    },
  } };
  t.after(() => { delete ctx.runs.adapters.antigravity; });

  for (const [text, message] of [['blocked', /needed approval/], ['empty', /ended without a reply/], ['image', null]]) {
    const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ agent: 'antigravity' }) });
    const res = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text }) });
    assert.equal(res.status, 201);
    if (message) {
      const queued = await json(`/api/sessions/${s.id}/queue`, { method: 'POST', body: JSON.stringify({ text: 'next' }) });
      assert.equal(queued.started, false);
    }
    finish();
    await ctx.runs.idle(s.id);
    const saved = await json(`/api/sessions/${s.id}`);
    const turn = saved.turns.at(-1);
    assert.equal(turn.status, message ? 'error' : 'done');
    if (message) {
      assert.match(turn.text, message);
      assert.deepEqual(saved.queue.map((item) => item.text), ['next']);
    } else {
      assert.equal(turn.images.length, 1);
    }
  }
});

test('a new run shows the window the chat already reported, not a guess', async () => {
  const { contextWindow } = await import('../server/runs.js');
  const turns = [{ context: { used: 1, window: 1_000_000 } }, { context: { used: 5 } }];
  assert.equal(contextWindow({ turns }, 'sonnet'), 1_000_000);
  assert.equal(contextWindow({ turns: [] }, 'sonnet'), null);
  assert.equal(contextWindow({ turns: [] }, 'sonnet[1m]'), 1_000_000);
});

test('a goal turn sends /goal with Sketchpad context beside it, and queued goals stay goals', async () => {
  const s = await json('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'scratch', agent: 'echo' }) });
  const empty = await api(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: '  ', goal: true }) });
  assert.equal(empty.status, 400);
  const { userTurn } = await json(`/api/sessions/${s.id}/turns`, { method: 'POST', body: JSON.stringify({ text: 'tests pass', goal: true }) });
  assert.equal(userTurn.goal, true);
  const queued = await json(`/api/sessions/${s.id}/queue`, { method: 'POST', body: JSON.stringify({ text: 'docs updated', goal: true }) });
  assert.equal(queued.queue?.[0]?.goal, true);
  await json(`/api/sessions/${s.id}/queue`, { method: 'POST', body: JSON.stringify({ text: 'plain' }) });
  await json(`/api/sessions/${s.id}/queue`, { method: 'POST', body: JSON.stringify({ text: 'Clear', goal: true }) });
  const end = Date.now() + 8000;
  while (Date.now() < end && (ctx.runs.isRunning(s.id) || ctx.store.getSession(s.id).queue.length)) await new Promise((r) => setTimeout(r, 20));
  await ctx.runs.idle(s.id);
  const turns = ctx.store.getSession(s.id).turns;
  assert.deepEqual(turns.filter((t) => t.role === 'user').map((t) => [t.text, Boolean(t.goal)]), [['tests pass', true], ['docs updated', true], ['plain', false], ['Clear', true]]);
  // "clear" controls the goal, so it goes as a bare /goal command without Sketchpad's context.
  assert.deepEqual(turns.filter((t) => t.role === 'agent').map((t) => t.text),
    ['Echo: tests pass [goal]', 'Echo: docs updated [goal] [resumed]', 'Echo: plain [resumed]', 'Echo: Clear [goal command] [resumed]']);
});

test('Antigravity gets a goal as the bare message and Sketchpad context as an appended system prompt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sketchpad-goal-'));
  fs.copyFileSync(path.join(ROOT, 'test', 'fixtures', 'antigravity-acp-goal.cjs'), path.join(dir, 'acp'));
  const adapter = createAntigravityAdapter({ command: process.execPath, models: [] });
  const events = [];
  const handle = adapter.start({ prompt: '/goal tests pass', systemContext: 'The user set a goal with /goal in their message.', cwd: dir, addDirs: [], onEvent: (e) => events.push(e) });
  await handle.done;
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(events.find((e) => e.type === 'result')?.text, 'message=/goal tests pass context=true');
});

test('hardware reading is served in normal mode behind pairing', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-hw-'));
  const config = loadConfig({ file: null, overrides: {
    dataDir, projectRoots: [],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } },
  } });
  const reading = { latest: { cpu: 12, ram: 64, gpu: 0 }, history: [], available: true, fresh: true };
  const srv = createServer({ config, hardwareStatus: async () => reading });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${srv.server.address().port}`;
  assert.equal((await fetch(url + '/api/hardware')).status, 401);
  const res = await fetch(url + '/api/hardware', { headers: { authorization: `Bearer ${srv.auth.token}` } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), reading);
});
