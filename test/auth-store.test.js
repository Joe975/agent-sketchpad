import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Auth, parseCookies, COOKIE, isLocalBrowser } from '../server/auth.js';
import { Store } from '../server/store.js';
import { Approvals, ruleScope, describeScope } from '../server/approvals.js';
import { describeRequest } from '../server/agents/summarize.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sp-test-'));

test('same-PC browsers pair through loopback, hostname and the PC LAN address', () => {
  const request = (remoteAddress, localAddress, host, extra = {}) => ({
    socket: { remoteAddress, localAddress }, headers: { host, ...extra },
  });
  for (const host of ['localhost:8830', '127.0.0.1:8830', `${os.hostname()}:8830`]) {
    assert.ok(isLocalBrowser(request('127.0.0.1', '127.0.0.1', host)));
  }
  assert.ok(isLocalBrowser(request('::1', '::1', '[::1]:8830')));
  assert.ok(isLocalBrowser(request('::ffff:127.0.0.1', '::ffff:127.0.0.1', 'localhost:8830')));
  assert.ok(isLocalBrowser(request('::ffff:192.168.1.50', '::ffff:192.168.1.50', '192.168.1.50:8830', {
    origin: 'http://192.168.1.50:8830', 'sec-fetch-site': 'same-origin',
  })));
  assert.ok(!isLocalBrowser(request('192.168.1.51', '192.168.1.50', '192.168.1.50:8830')));
  assert.ok(!isLocalBrowser(request('192.168.1.51', '192.168.1.50', 'localhost:8830', { 'x-forwarded-for': '127.0.0.1' })));
  assert.ok(!isLocalBrowser(request('127.0.0.1', '127.0.0.1', 'foreign.example:8830')));
  assert.ok(!isLocalBrowser(request('127.0.0.1', '127.0.0.1', 'localhost:8830', { origin: 'http://elsewhere.example' })));
  assert.ok(!isLocalBrowser(request('127.0.0.1', '127.0.0.1', 'localhost:8830', { 'sec-fetch-site': 'cross-site' })));
});

test('PIN pairs once, expires, and locks after 5 misses', () => {
  let now = 1_000_000;
  const dir = tmp();
  const auth = new Auth(dir, { now: () => now });
  assert.equal(new Auth(dir).token, auth.token, 'token persists');

  const pin = auth.newPin();
  assert.equal(auth.tryPin('nope'), null);
  assert.equal(auth.tryPin(pin), auth.token);
  assert.equal(auth.tryPin(pin), null, 'PIN is single use');

  const pin2 = auth.newPin();
  now += 11 * 60 * 1000;
  assert.equal(auth.tryPin(pin2), null, 'expired');

  const pin3 = auth.newPin();
  for (let i = 0; i < 5; i++) auth.tryPin('000000' === pin3 ? '111111' : '000000');
  assert.equal(auth.tryPin(pin3), null, 'locked after 5 misses');
});

test('requests authenticate by cookie or bearer token', () => {
  const auth = new Auth(tmp());
  assert.ok(auth.checkRequest({ headers: { cookie: `a=1; ${COOKIE}=${auth.token}` } }));
  assert.ok(auth.checkRequest({ headers: { authorization: `Bearer ${auth.token}` } }));
  assert.ok(!auth.checkRequest({ headers: { cookie: `${COOKIE}=wrong` } }));
  assert.ok(!auth.checkRequest({ headers: {} }));
  assert.deepEqual(parseCookies('a=1; b=x%20y'), { a: '1', b: 'x y' });
});

test('a malformed cookie from another app on this host is ignored', () => {
  assert.deepEqual(parseCookies(`other=%E0%A4%A; ${COOKIE}=abc%20d`), { other: '%E0%A4%A', [COOKIE]: 'abc d' });
});

test('listing chats rereads only the ones that changed', (t) => {
  const store = new Store(tmp());
  const a = store.createSession({ title: 'A', projectId: 'p', agent: 'claude' });
  const b = store.createSession({ title: 'B', projectId: 'p', agent: 'claude' });
  assert.equal(store.listSessions().length, 2);
  const read = t.mock.method(fs, 'readFileSync');
  assert.equal(store.listSessions().length, 2);
  assert.equal(read.mock.callCount(), 0, 'nothing changed');
  // Another process or a restart may write the file, so the list follows the disk rather than this object.
  new Store(store.dataDir).saveSession({ ...a, title: 'A renamed' });
  assert.deepEqual(store.listSessions().map((s) => s.title).sort(), ['A renamed', 'B']);
  assert.equal(read.mock.callCount(), 1);
  store.deleteSession(b.id);
  assert.deepEqual(store.listSessions().map((s) => s.title), ['A renamed']);
});

test('a damaged chat file does not hide the other chats', (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const store = new Store(tmp());
  const bad = store.createSession({ title: 'Bad', projectId: 'p', agent: 'claude' });
  store.createSession({ title: 'Good', projectId: 'p', agent: 'claude' });
  fs.writeFileSync(path.join(store.sessionDir(bad.id), 'session.json'), '');
  assert.deepEqual(store.listSessions().map((s) => s.title), ['Good']);
  assert.ok(logged.mock.callCount() > 0);
});

test('deleting a chat works even when an agent left a folder that cannot be removed', (t) => {
  t.mock.method(console, 'error', () => {});
  const store = new Store(tmp());
  const s = store.createSession({ title: 'Locked', projectId: 'p', agent: 'codex' });
  const dir = store.sessionDir(s.id);
  fs.mkdirSync(path.join(dir, 'pytest-locked'));
  const rm = fs.rmSync;
  t.mock.method(fs, 'rmSync', (target, options) => {
    if (String(target).endsWith('pytest-locked')) throw Object.assign(new Error('no access'), { code: 'EPERM' });
    return rm(target, options);
  });
  store.deleteSession(s.id);
  assert.deepEqual(store.listSessions(), []);
  assert.equal(store.getSession(s.id), null);
  assert.deepEqual(fs.readdirSync(dir), ['pytest-locked'], 'everything else is gone');
});

test('store keeps sessions, rejects path tricks, collects outbox images', () => {
  const store = new Store(tmp());
  const s = store.createSession({ projectId: 'scratch', agent: 'echo' });
  assert.equal(store.getSession(s.id).agent, 'echo');
  assert.equal(store.getSession('../etc'), null);
  assert.equal(store.filePath(s.id, '../session.json'), null);
  assert.throws(() => store.sessionDir('..'));

  const out = store.outboxDir(s.id, 'turn-1');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'my shot.png'), 'x');
  fs.writeFileSync(path.join(out, 'notes.txt'), 'x');
  const got = store.collectOutbox(s.id, 'turn-1');
  assert.equal(got.length, 1);
  assert.match(got[0], /^my_shot-.*\.png$/);
  assert.ok(fs.existsSync(store.filePath(s.id, got[0])));
});

test('an atomic session save retries a temporarily locked destination', (t) => {
  const store = new Store(tmp());
  const session = store.createSession({ title: 'Before', projectId: 'scratch', agent: 'echo' });
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    attempts++;
    if (attempts < 3) {
      assert.equal(store.getSession(session.id).title, 'Before');
      throw Object.assign(new Error('destination locked'), { code: 'EPERM' });
    }
    return rename(source, destination);
  });
  session.title = 'After';
  store.saveSession(session);
  assert.equal(attempts, 3);
  assert.equal(store.getSession(session.id).title, 'After');
});

test('scene save merges new files and drops unreferenced ones', () => {
  const store = new Store(tmp());
  const s = store.createSession({ projectId: 'scratch', agent: 'echo' });
  store.saveScene(s.id, { elements: [{ id: 'e1', fileId: 'f1' }], files: { f1: { id: 'f1', dataURL: 'data:a' } } });
  // Second save sends no files: f1 must survive because e1 still uses it.
  store.saveScene(s.id, { elements: [{ id: 'e1', fileId: 'f1' }, { id: 'e2', fileId: 'f2' }], files: { f2: { id: 'f2' } } });
  assert.deepEqual(Object.keys(store.getScene(s.id).files).sort(), ['f1', 'f2']);
  const r = store.saveScene(s.id, { elements: [{ id: 'e2', fileId: 'f2' }, { id: 'e1', fileId: 'f1', isDeleted: true }] });
  assert.deepEqual(r.fileIds, ['f2']);
});

test('approvals resolve, time out, and deny when the run ends', async () => {
  const a = new Approvals({ timeoutMs: 50 });
  const secret = a.registerRun({ sessionId: 's', turnId: 't', agent: 'claude' });
  await assert.rejects(a.request({ secret: 'bad', toolName: 'Bash', input: {} }), /unknown run/);

  let seen;
  a.once('request', (r) => (seen = r));
  const p = a.request({ secret, toolName: 'Bash', input: { command: 'npm test' } });
  assert.equal(seen.detail, 'npm test');
  a.resolve(seen.id, true);
  assert.deepEqual(await p, { allow: true, message: 'Approved on tablet' });

  assert.equal((await a.request({ secret, toolName: 'Bash', input: {} })).allow, false, 'timeout denies');

  const p2 = a.request({ secret, toolName: 'Bash', input: {} });
  a.unregisterRun(secret);
  assert.deepEqual(await p2, { allow: false, message: 'Run ended' });
  assert.equal(a.pending().length, 0);
});

test('always allow saves a per-project rule, skips later prompts and survives a restart', async () => {
  const rulesFile = path.join(tmp(), 'approval-rules.json');
  const a = new Approvals({ rulesFile });
  const secret = a.registerRun({ sessionId: 's', turnId: 't', agent: 'antigravity', projectId: 'p1' });
  let seen = [];
  a.on('request', (r) => seen.push(r));

  const first = a.request({ secret, toolName: 'run_command', input: { CommandLine: 'npm test' } });
  const waiting = a.request({ secret, toolName: 'run_command', input: { CommandLine: 'npm test' } });
  assert.equal(seen[0].always, 'this exact command');
  a.resolve(seen[0].id, true, undefined, { always: true });
  assert.equal((await first).allow, true);
  assert.deepEqual(await waiting, { allow: true, message: 'Allowed by a saved rule' }, 'matching pending request is released');

  seen = [];
  assert.equal((await a.request({ secret, toolName: 'run_command', input: { CommandLine: ' npm test ' } })).allow, true);
  assert.equal(seen.length, 0, 'saved rule answers without asking');

  // A different command, another project or another agent still asks.
  const other = [
    [secret, { CommandLine: 'npm test -- --watch' }],
    [a.registerRun({ sessionId: 's', turnId: 't', agent: 'antigravity', projectId: 'p2' }), { CommandLine: 'npm test' }],
    [a.registerRun({ sessionId: 's', turnId: 't', agent: 'claude', projectId: 'p1' }), { CommandLine: 'npm test' }],
  ];
  for (const [s, input] of other) {
    const p = a.request({ secret: s, toolName: 'run_command', input });
    assert.equal(seen.length, 1);
    a.resolve(seen.pop().id, false);
    assert.equal((await p).allow, false);
  }

  // Allow once and deny-with-always don't save anything.
  const once = a.request({ secret, toolName: 'write_file', input: { TargetFile: 'C:/x.txt' } });
  a.resolve(seen.pop().id, true);
  await once;
  const denied = a.request({ secret, toolName: 'write_file', input: { TargetFile: 'C:/x.txt' } });
  a.resolve(seen.pop().id, false, undefined, { always: true });
  await denied;

  const reloaded = new Approvals({ rulesFile });
  const rules = reloaded.listRules();
  assert.equal(rules.length, 1);
  assert.deepEqual({ ...rules[0], id: 0, createdAt: 0 }, { id: 0, createdAt: 0, projectId: 'p1', agent: 'antigravity',
    toolName: 'run_command', kind: 'command', target: 'npm test', description: 'this exact command' });
  assert.equal(reloaded.removeRule(rules[0].id), true);
  assert.equal(new Approvals({ rulesFile }).listRules().length, 0);
});

test('rule scope uses the command, then the file or address, then the whole tool', () => {
  assert.deepEqual(ruleScope('Bash', { command: 'ls', description: 'x' }), { toolName: 'Bash', kind: 'command', target: 'ls' });
  assert.deepEqual(ruleScope('edit_file', { TargetFile: 'C:/a.js' }), { toolName: 'edit_file', kind: 'target', target: 'C:/a.js' });
  assert.equal(describeScope(ruleScope('browser', {})), 'every browser request');
  assert.equal(describeScope(ruleScope('browser', undefined)), 'every browser request');
});

test('an approval answer reaches the agent even if its rule cannot be saved', async (t) => {
  t.mock.method(console, 'error', () => {});
  const approvals = new Approvals({ rulesFile: path.join(tmp(), 'missing-folder', 'rules.json') });
  const secret = approvals.registerRun({ runId: 'r', agent: 'claude', projectId: 'p' });
  approvals.once('request', (r) => approvals.resolve(r.id, true, undefined, { always: true }));
  assert.equal((await approvals.request({ secret, toolName: 'Bash', input: { command: 'npm test' } })).allow, true);
});

test('an approval shows the whole command, and what an edit would change', () => {
  const command = `echo ${'a'.repeat(900)}\nrm -rf build`;
  assert.equal(describeRequest({ command }), command);
  assert.equal(describeRequest({ command: 'npm test', description: 'Run tests' }), 'npm test\n\ndescription: Run tests');
  assert.equal(describeRequest({ file_path: 'C:/a.js', old_string: 'one\ntwo', new_string: '' }),
    'C:/a.js\n\nold_string:\none\ntwo\n\nnew_string: ');
  assert.match(describeRequest({ command: 'x'.repeat(30_000) }), /\[10000 more characters not shown\]$/);
});
