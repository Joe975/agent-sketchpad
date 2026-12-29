import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { codexItemEvents, commandRequest, elicitationRequest } from '../server/agents/codex-app-server.js';
import { createCodexAdapter } from '../server/agents/codex.js';
import { Approvals } from '../server/approvals.js';
import { ROOT } from '../server/config.js';

const adapter = createCodexAdapter({ command: process.execPath, models: [], sandbox: 'workspace-write', writableDirs: ['C:/shared'],
  appServerArgs: [path.join(ROOT, 'test', 'fixtures', 'codex-app-server.cjs')] });

/** One Codex turn against the fake server, answering through real Approvals. */
function run(approvals, prompt, { projectId = 'garden', ...options } = {}) {
  const events = [];
  const secret = approvals.registerRun({ runId: 'r', sessionId: 's', turnId: 't', agent: 'codex', projectId });
  const handle = adapter.start({ prompt, cwd: os.tmpdir(), addDirs: [os.tmpdir()], onEvent: (e) => events.push(e),
    requestApproval: (request) => approvals.request({ ...request, secret }), ...options });
  const done = handle.done.then((outcome) => {
    approvals.unregisterRun(secret);
    return { events, outcome, text: events.findLast((e) => e.type === 'text')?.text, session: events.find((e) => e.type === 'session')?.agentSessionId };
  });
  return { handle, done };
}

/** Approvals that answer every card the same way and remember what was asked. */
function answering(allow, options) {
  const approvals = new Approvals(options);
  const asked = [];
  approvals.on('request', (a) => { asked.push(a); setImmediate(() => approvals.resolve(a.id, allow)); });
  return { approvals, asked };
}

test('Codex app-server: an ordinary turn, then a resumed one with a sketch and model choice', async () => {
  const { approvals, asked } = answering(true);
  const first = await run(approvals, 'hello').done;
  assert.deepEqual(first.events.slice(1), [
    { type: 'tool', name: 'shell', detail: 'echo hi' },
    { type: 'usage', used: 1234, window: 200000 },
    { type: 'text', text: 'done' },
    { type: 'result', text: null, isError: false },
  ], 'helper threads and retried connection errors stay out');
  assert.deepEqual(first.outcome, { code: 0, cancelled: false });
  const next = await run(approvals, 'again', { resumeId: first.session, imagePath: 'C:/s/sketch.png', model: 'm1', effort: 'high' }).done;
  assert.equal(next.session, first.session);
  assert.equal(next.text, 'done image m1 high');
  assert.equal(asked.length, 0);
});

test('an app is asked about once, then allowed in every project until the rule is removed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-codex-'));
  const rulesFile = path.join(dir, 'rules.json');
  const { approvals, asked } = answering(true, { rulesFile });
  assert.equal((await run(approvals, '[app Paint]').done).text, 'accept,accept');
  assert.equal(asked.length, 1, 'Codex asks at each step; the tablet asks once');
  assert.equal(asked[0].app, 'Paint');
  assert.equal(asked[0].always, null);

  const later = answering(false, { rulesFile }); // a restarted server, another project
  assert.equal((await run(later.approvals, '[app Paint]', { projectId: 'workshop' }).done).text, 'accept,accept');
  assert.equal(later.asked.length, 0);
  assert.equal((await run(later.approvals, '[app Notes]', { projectId: 'workshop' }).done).text, 'decline,decline');
  assert.equal(later.asked.length, 2, 'another app is a new question, and a refusal is not remembered');

  const [rule] = later.approvals.listRules();
  assert.equal(rule.description, 'Paint');
  later.approvals.removeRule(rule.id);
  assert.equal((await run(later.approvals, '[app Paint]').done).text, 'decline,decline');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('where rules cannot be saved, allowing an app covers that run only', async () => {
  const { approvals, asked } = answering(true, { canSaveRules: () => false });
  assert.equal((await run(approvals, '[app Paint]').done).text, 'accept,accept');
  assert.equal(asked.length, 1, 'asked once within the run');
  assert.equal(asked[0].appRemembered, false);
  assert.equal(approvals.listRules().length, 0);
  assert.equal((await run(approvals, '[app Paint]').done).text, 'accept,accept');
  assert.equal(asked.length, 2, 'the next run asks again');
});

test('an app rule covers only the agent it was given to', async () => {
  const { approvals, asked } = answering(true);
  await run(approvals, '[app Paint]').done;
  const secret = approvals.registerRun({ agent: 'claude', projectId: 'garden' });
  await approvals.request({ secret, toolName: 'Screen control', input: {}, app: { id: 'paint.exe', label: 'Paint' } });
  assert.equal(asked.length, 2);
});

test('leaving the sandbox is asked every time, and Allow or Deny decides', async () => {
  const { approvals, asked } = answering(true);
  assert.equal((await run(approvals, '[git]').done).text, 'accept');
  assert.equal(asked[0].detail, `git commit -m x\n\nFolder: ${fs.realpathSync.native(os.tmpdir())}\nCodex says: Git is read-only here`);
  assert.equal(asked[0].always, null, 'no Always allow outside the project repo');
  assert.equal((await run(approvals, '[git]').done).text, 'accept');
  assert.equal(asked.length, 2, 'allowing once does not cover the next request');

  const no = answering(false);
  const denied = await run(no.approvals, '[git]').done;
  assert.equal(denied.text, 'decline');
  assert.ok(denied.events.some((e) => e.type === 'denied'), 'the refusal shows in the log');
});

test('Always allow Git commits covers later commits in that project only, and never a push', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-commits-'));
  execFileSync('git', ['init', '-q', cwd]);
  const approvals = new Approvals();
  const asked = [];
  approvals.on('request', (a) => { asked.push(a); setImmediate(() => approvals.resolve(a.id, true, null, { always: true })); });
  await run(approvals, '[git]', { cwd }).done;
  assert.equal(asked[0].always, 'Git commits and merges');
  assert.equal(asked[0].alwaysLabel, 'Always allow Git commits');
  assert.equal((await run(approvals, '[git git merge --no-ff other]', { cwd }).done).text, 'accept');
  assert.equal(asked.length, 1, 'a different commit or merge is covered');

  await run(approvals, '[git git push]', { cwd }).done;
  assert.equal(asked.length, 2);
  assert.equal(asked[1].always, null);
  await run(approvals, '[git git push]', { cwd }).done;
  assert.equal(asked.length, 3, 'a push is asked every time');
  await run(approvals, '[git]', { cwd, projectId: 'workshop' }).done;
  assert.equal(asked.length, 4, 'another project asks for itself');

  assert.equal(approvals.listRules()[0].description, 'Git commits and merges');
  for (const rule of approvals.listRules()) approvals.removeRule(rule.id);
  await run(approvals, '[git]', { cwd }).done;
  assert.equal(asked.length, 5);
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('an edit outside the sandbox shows its files, and one with nothing to show is refused', async () => {
  const { approvals, asked } = answering(true);
  assert.equal((await run(approvals, '[edit]').done).text, 'accept,decline');
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, /update C:\/other\/a\.txt\n\+hello/);
});

test('read-only runs cannot ask to leave the sandbox, and typing into a terminal is refused', async () => {
  assert.equal((await run(answering(true).approvals, 'look', { readOnly: true }).done).text, 'done'); // the fake checks the policy
  assert.equal(commandRequest({ kind: 'writeStdin', command: 'y' }), null);
  assert.equal(commandRequest({}), null);
});

test('stopping a run cancels an open sandbox question', async () => {
  const approvals = new Approvals();
  const asked = new Promise((resolve) => approvals.once('request', resolve));
  const { handle, done } = run(approvals, '[git]');
  await asked;
  handle.cancel();
  assert.equal((await done).outcome.cancelled, true);
  assert.equal(approvals.pending().length, 0);
});

test('stopping a run answers the open question and ends as cancelled', async () => {
  const approvals = new Approvals();
  const asked = new Promise((resolve) => approvals.once('request', resolve));
  const { handle, done } = run(approvals, '[app Paint]');
  await asked;
  const stopped = Date.now();
  handle.cancel();
  const { outcome, events } = await done;
  assert.ok(Date.now() - stopped < 1500, 'Codex stops by itself; the 2 s kill is a fallback');
  assert.equal(outcome.cancelled, true);
  assert.ok(!events.some((e) => e.type === 'error'));
  assert.equal(approvals.pending().length, 0);
  assert.equal(approvals.listRules().length, 0);
});

test('failed turns, a crash and a missing program are reported', async () => {
  const { approvals } = answering(true);
  const [failed, crashed, form, missing] = await Promise.all([
    run(approvals, '[fail]').done, run(approvals, '[crash]').done, run(approvals, '[form]').done,
    (async () => {
      const events = [];
      await createCodexAdapter({ command: 'no-such-codex', models: [] }).start({ prompt: 'x', cwd: os.tmpdir(), addDirs: [], onEvent: (e) => events.push(e) }).done;
      return { events };
    })(),
  ]);
  const message = ({ events }) => events.find((e) => e.type === 'error')?.message ?? '';
  assert.equal(message(failed), 'Usage limit reached');
  assert.match(message(crashed), /exited before replying \(code 3\)/);
  assert.equal(form.text, 'decline', 'a form that needs typing is refused, not left hanging');
  assert.match(message(missing), /Could not start Codex/);
});

test('only a plain app request can be remembered', () => {
  const meta = { connector_id: 'computer-use', persist: ['session', 'always'], tool_params: { app: 'X.exe' } };
  const request = (_meta, extra) => elicitationRequest({ mode: 'form', message: 'm', serverName: 'node_repl', _meta, ...extra });
  assert.deepEqual(request(meta).app, { id: 'x.exe', label: 'X.exe' });
  for (const other of [{ ...meta, persist: ['session'] }, { ...meta, connector_id: 'mail' }, { ...meta, tool_params: { app: 'X.exe', action: 'delete' } }, undefined]) {
    assert.equal(request(other).app, undefined);
    assert.equal(request(other).once, true);
  }
  assert.equal(request(meta, { mode: 'url' }), null);
});

test('app-server items map to the same log lines as exec', () => {
  assert.deepEqual(codexItemEvents({ type: 'fileChange', changes: [{ path: 'C:/a/b.txt' }] }), [{ type: 'tool', name: 'edit', detail: 'b.txt' }]);
  assert.deepEqual(codexItemEvents({ type: 'reasoning' }), []);
  assert.deepEqual(codexItemEvents({ type: 'mcpToolCall', tool: 'js', arguments: { title: 'Press' } }), [{ type: 'tool', name: 'js', detail: 'Press' }]);
});

test('goal turns and appServer: false stay on codex exec', async () => {
  // The stand-in "codex" is node, which refuses the `exec` arguments; app-server mode would have answered.
  for (const [cfg, prompt] of [[{}, '/goal tests pass'], [{ appServer: false }, 'hello']]) {
    const handle = createCodexAdapter({ command: process.execPath, models: [], ...cfg })
      .start({ prompt, cwd: os.tmpdir(), addDirs: [], onEvent() {} });
    const { stderr } = await handle.done;
    assert.match(stderr, /exec/);
  }
});
