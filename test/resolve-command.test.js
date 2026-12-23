import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commandLine, resolveCommand } from '../server/agents/resolve-command.js';

const NPM_SHIM = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`;

function fakeFs(files) {
  const lower = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  return { exists: (f) => lower.has(f.toLowerCase()), read: (f) => lower.get(f.toLowerCase()) };
}

const base = { platform: 'win32', node: 'C:\\node\\node.exe', env: { PATH: 'C:\\tools;C:\\npm', ComSpec: 'C:\\Windows\\cmd.exe' } };

test('a native exe on PATH wins over a later npm shim', () => {
  const fs = fakeFs({ 'C:\\tools\\claude.exe': '', 'C:\\npm\\claude.cmd': NPM_SHIM });
  assert.deepEqual(resolveCommand('claude', { ...base, ...fs }), { file: 'C:\\tools\\claude.exe', args: [] });
});

test('an npm .cmd shim is unwrapped to node and its script', () => {
  const script = 'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
  const fs = fakeFs({ 'C:\\npm\\codex.cmd': NPM_SHIM, [script]: '' });
  assert.deepEqual(resolveCommand('codex', { ...base, ...fs }), { file: 'C:\\node\\node.exe', args: [script] });
  assert.deepEqual(resolveCommand('C:\\npm\\codex.cmd', { ...base, ...fs }), { file: 'C:\\node\\node.exe', args: [script] });
});

test('a shim that launches a bundled exe runs the exe directly', () => {
  const exe = 'C:\\npm\\node_modules\\agent\\bin\\agent.exe';
  const fs = fakeFs({ 'C:\\npm\\agent.cmd': `"%~dp0\\node_modules\\agent\\bin\\agent.exe" %*`, [exe]: '' });
  assert.deepEqual(resolveCommand('agent', { ...base, ...fs }), { file: exe, args: [] });
});

test('other batch files run through cmd.exe; unknown commands and other platforms are left alone', () => {
  const fs = fakeFs({ 'C:\\tools\\agy.bat': '@echo off\r\nsomething %*' });
  assert.deepEqual(resolveCommand('agy', { ...base, ...fs }), { file: 'C:\\Windows\\cmd.exe', args: ['/d', '/s', '/c'], batch: 'C:\\tools\\agy.bat' });
  assert.deepEqual(resolveCommand('missing', { ...base, ...fakeFs({}) }), { file: 'missing', args: [] });
  assert.deepEqual(resolveCommand('codex', { ...base, platform: 'linux', ...fakeFs({}) }), { file: 'codex', args: [] });
});

test('a batch file gets its arguments unchanged, and none of them run as commands', { skip: process.platform !== 'win32' }, (t) => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-batch-')), 'with space & more');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'print.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');
  // Not the shape npm writes, so it can't be unwrapped.
  fs.writeFileSync(path.join(dir, 'agent.cmd'), '@echo off\r\ncd /d "%~dp0"\r\nnode print.cjs %*\r\n');
  const args = ['-p', '--name', 'Sketchpad: a & echo pwned', 'say "hi" & echo pwned', '%PATH% ^ (x) | more > out.txt', 'C:\\dir\\', ''];
  const run = commandLine(path.join(dir, 'agent.cmd'), args);
  const { stdout, stderr } = spawnSync(run.file, run.args, { ...run.options, encoding: 'utf8', windowsHide: true });
  assert.equal(stderr, '');
  assert.deepEqual(JSON.parse(stdout), args);
});
