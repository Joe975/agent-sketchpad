import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnJsonl } from '../server/agents/proc.js';

// A fake agent that prints its result, then leaves a background server holding its pipes, and exits.
const FAKE = `
const { spawn } = require('node:child_process');
console.log(JSON.stringify({ type: 'result', text: 'ok' }));
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'inherit' }).unref();
`;

test('a run ends when the agent exits even if a background server keeps its pipes open', async () => {
  const events = [];
  const started = Date.now();
  const handle = spawnJsonl({
    command: process.execPath, args: ['-e', FAKE], stdinText: '', graceMs: 200,
    parse: (obj) => [obj], onEvent: (ev) => events.push(ev),
  });
  const { code } = await handle.done;
  assert.equal(code, 0);
  assert.equal(events[0].type, 'result');
  assert.ok(Date.now() - started < 5000);
});

// A resumed Claude session can print an early result for a queued notice, then keep working.
const EARLY_RESULT = `
console.log(JSON.stringify({ type: 'result', text: '' }));
setTimeout(() => console.log(JSON.stringify({ type: 'text', text: 'working' })), 400);
setTimeout(() => console.log(JSON.stringify({ type: 'result', text: 'final' })), 800);
`;

test('an early result does not cut off an agent that keeps working', async () => {
  const events = [];
  const handle = spawnJsonl({
    command: process.execPath, args: ['-e', EARLY_RESULT], stdinText: '', graceMs: 100, hangMs: 600,
    parse: (obj) => [obj], onEvent: (ev) => events.push(ev),
  });
  await handle.done;
  assert.deepEqual(events.map((e) => e.text), ['', 'working', 'final']);
});

test('an agent that goes quiet after its result is stopped', async () => {
  const handle = spawnJsonl({
    command: process.execPath, args: ['-e', "console.log(JSON.stringify({ type: 'result', text: 'ok' })); setTimeout(() => {}, 30000);"],
    stdinText: '', graceMs: 100, hangMs: 200, parse: (obj) => [obj], onEvent: () => {},
  });
  const started = Date.now();
  await handle.done;
  assert.ok(Date.now() - started < 5000);
});
