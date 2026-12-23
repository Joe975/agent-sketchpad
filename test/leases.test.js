import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLeases } from '../server/leases.js';

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-test-'));
  const config = { dataDir, leases: { gpu: true, repo: false } };
  const file = path.join(dataDir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(config));
  const env = { ...process.env, SKETCHPAD_LEASE_CONFIG: file };
  const cli = path.resolve(import.meta.dirname, '../scripts/leases.mjs');
  const handles = [];
  t.after(() => {
    for (const handle of handles) handle.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { cli, env, open(clock) {
    const handle = openLeases(config, clock);
    handles.push(handle);
    return handle;
  } };
}

test('two clients share exclusive resources and expired tokens cannot affect replacements', t => {
  let now = 1;
  const { open } = fixture(t);
  const a = open(() => now);
  const b = open(() => now);
  assert.throws(() => a.acquire('typo', 'a', 'test'));
  const first = a.acquire('gpu', 'a', 'render');
  assert.ok(b.acquire('gpu', 'b', 'render').busy);
  assert.equal(JSON.stringify(b.status()).includes(first.token), false);
  now += 500000;
  assert.equal(a.heartbeat(first.token).stop, false);
  now += 200000;
  assert.ok(b.acquire('gpu', 'b', 'render').busy);
  now += 400000;
  const next = b.acquire('gpu', 'b', 'render');
  assert.ok(next.token);
  assert.equal(a.release(first.token).released, false);
  assert.equal(b.release(next.token).released, true);
});

test('claim validates preview, protects checkouts, extends and expires without reviving jobs', t => {
  let now = 100;
  const l = fixture(t).open(() => now);
  const repo = l.acquire('repo', 'a', 'edit');
  const gpu = l.acquire('gpu', 'b', 'render');
  assert.throws(() => l.control('claim', { ids: [] }));
  const { claim } = l.control('claim', { ids: [gpu.id], minutes: 60 });
  assert.equal(l.heartbeat(repo.token).stop, false);
  assert.equal(l.heartbeat(gpu.token).stop, true);
  assert.ok(l.acquire('gpu', 'a', 'test').busy);
  assert.throws(() => l.control('release', { claimId: 'old' }));
  l.control('extend', { claimId: claim.id, minutes: 60 });
  now = claim.until;
  assert.ok(l.status().claim);
  now += 3600000;
  assert.equal(l.status().claim, null);
  assert.equal(l.status().leases.length, 0);
  l.control('claim', { ids: [] });
  now += 86400000;
  assert.ok(l.status().claim);
});

test('MCP exposes coordination only and shares CLI state', t => {
  const { cli, env, open } = fixture(t);
  const ledger = open();
  const input = ['initialize', 'tools/list', 'tools/call'].map((method, id) =>
    JSON.stringify({ method, id, params: { name: 'acquire', arguments: { resource: 'gpu', owner: 'a', task: 'test' } } })).join('\n');
  const result = spawnSync(process.execPath, [cli, 'mcp'], { env, input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const [, list, call] = result.stdout.trim().split('\n').map(line => JSON.parse(line).result);
  assert.deepEqual(list.tools.map(t => t.name), ['status', 'acquire', 'heartbeat', 'release']);
  assert.equal(ledger.status().leases[0].resource, 'gpu');
  const { token } = JSON.parse(call.content[0].text);
  const release = spawnSync(process.execPath, [cli, 'release', token], { env });
  assert.equal(JSON.parse(release.stdout).released, true);
});

test('claim stops a managed child', { timeout: 15000 }, async t => {
  const { cli, env, open } = fixture(t);
  const ledger = open();
  const wrapper = spawn(process.execPath, [cli, 'run', 'gpu', 'worker', 'sample', process.execPath,
    '-e', 'console.log("ready"); setTimeout(() => {}, 12000)'], { env });
  const exit = once(wrapper, 'exit');
  await once(wrapper.stdout, 'data');
  const [job] = ledger.status().leases;
  ledger.control('claim', { ids: [job.id] });
  assert.notEqual((await exit)[0], 0);
});
