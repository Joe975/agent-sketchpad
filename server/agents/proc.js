import { spawn, execFile } from 'node:child_process';
import readline from 'node:readline';
import { commandLine } from './resolve-command.js';

/** Kill a process and its children. Windows needs taskkill /T for the tree. */
export function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  } else {
    child.kill('SIGTERM');
  }
}

/**
 * Spawn a CLI that prints one JSON object per line. Each parsed object goes
 * through parse() -> array of normalized events -> onEvent().
 * Returns { cancel(), done: Promise<{ code, stderr, cancelled }> }.
 */
export function spawnJsonl({ command, args, cwd, env, stdinText, parse, onEvent, graceMs = 2000, hangMs = 60_000 }) {
  const run = commandLine(command, args);
  const child = spawn(run.file, run.args, {
    ...run.options,
    cwd,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  let cancelled = false;

  let hangTimer = null;
  const done = new Promise((resolve) => {
    let settled = false;
    const settle = (code) => {
      if (settled) return;
      settled = true;
      // A server the agent started keeps our pipes open; stop listening so the run can end.
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, stderr, cancelled });
    };
    child.on('error', (err) => {
      onEvent({ type: 'error', message: `Could not start ${command}: ${err.message}` });
      settle(-1);
    });
    child.on('close', settle);
    // 'close' waits for every holder of the pipes, including background servers the agent launched.
    child.on('exit', (code) => setTimeout(() => settle(code), graceMs).unref());
    // The CLI should exit soon after its last result. A resumed session can answer a queued
    // background-task notice with an early result and then start the real prompt, so only
    // stop a process that has said nothing since a result. Any later output cancels the wait.
    child.on('result-seen', () => {
      clearTimeout(hangTimer);
      hangTimer = setTimeout(() => {
        if (settled) return;
        child.kill();
        setTimeout(() => settle(0), graceMs).unref();
      }, hangMs).unref();
    });
    child.on('activity', () => clearTimeout(hangTimer));
  });

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    line = line.trim();
    if (!line.startsWith('{')) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      return;
    }
    const events = parse(obj);
    child.emit(events.some((ev) => ev.type === 'result') ? 'result-seen' : 'activity');
    for (const ev of events) onEvent(ev);
  });
  child.stderr.on('data', (d) => {
    stderr = (stderr + d.toString()).slice(-8000);
  });

  child.stdin.on('error', () => {});
  child.stdin.end(stdinText ?? '');

  return {
    cancel() {
      cancelled = true;
      killTree(child);
    },
    done,
  };
}
