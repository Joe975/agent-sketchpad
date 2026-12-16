import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveCommand } from '../server/agents/resolve-command.js';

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
  assert.deepEqual(resolveCommand('agy', { ...base, ...fs }), { file: 'C:\\Windows\\cmd.exe', args: ['/d', '/s', '/c', 'C:\\tools\\agy.bat'] });
  assert.deepEqual(resolveCommand('missing', { ...base, ...fakeFs({}) }), { file: 'missing', args: [] });
  assert.deepEqual(resolveCommand('codex', { ...base, platform: 'linux', ...fakeFs({}) }), { file: 'codex', args: [] });
});
