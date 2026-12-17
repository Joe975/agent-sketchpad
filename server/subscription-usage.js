import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const PROVIDERS = ['claude', 'codex', 'antigravity'];
const MAX_AGE = 90 * 60 * 1000;

const COLLECT_TIMEOUT = 90_000;

/** Run the configured collector once so the snapshot holds fresh readings. refreshCommand is an argv array. */
export function runCollector(refreshCommand) {
  return new Promise((resolve, reject) => {
    if (!Array.isArray(refreshCommand) || !refreshCommand.length) return reject(new Error('No usage refresh command configured'));
    const [command, ...args] = refreshCommand;
    execFile(command, args, { timeout: COLLECT_TIMEOUT, windowsHide: true }, (error) => {
      // Exit 1 means no provider answered; the snapshot still marks each one stale.
      if (!error || error.code === 1) resolve();
      else reject(new Error(error.code === 'ENOENT' ? 'Usage collector not found' : 'Usage collector failed'));
    });
  });
}

function timestamp(value) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

export function createSubscriptionUsage({
  snapshot,
  refreshCommand = null,
  now = Date.now,
  collect = () => runCollector(refreshCommand),
} = {}) {
  let collecting = null;
  const read = async ({ refresh = false } = {}) => {
    if (refresh) {
      // Taps from two devices share one collector run.
      collecting ??= Promise.resolve().then(collect).finally(() => { collecting = null; });
      await collecting;
    }
    let providers = [];
    try {
      const saved = JSON.parse(await readFile(snapshot, 'utf8'));
      if (Array.isArray(saved?.providers)) providers = saved.providers;
    } catch {
      // The collector may be missing or writing the next snapshot.
    }
    const time = now();
    return PROVIDERS.map((id) => {
      const provider = providers.find((row) => row?.provider === id);
      const observedAt = timestamp(provider?.observed_at);
      const stale = provider?.status !== 'ok' || observedAt > time + 60_000 || time - observedAt >= MAX_AGE;
      const windows = [];
      if (Number.isFinite(observedAt) && Array.isArray(provider.windows)) {
        for (const row of provider.windows) {
          if (!row || !Number.isFinite(row.used_pct) || row.used_pct < 0 || row.used_pct > 100) continue;
          if (typeof row.window !== 'string' || !/^(?:weekly|[1-9]\d*[hd])$/.test(row.window)) continue;
          const scope = typeof row.scope === 'string' ? row.scope : null;
          if (id === 'antigravity' && !/^Gemini\b/i.test(scope ?? '')) continue;
          const reset = timestamp(row.resets_at);
          windows.push({
            window: row.window,
            scope,
            usedPct: row.used_pct,
            resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
            stale: stale || reset <= time,
          });
        }
      }
      return {
        id,
        observedAt: windows.length ? new Date(observedAt).toISOString() : null,
        windows,
      };
    });
  };
  // Update only makes sense with a command that collects new readings.
  read.canRefresh = Array.isArray(refreshCommand) && refreshCommand.length > 0;
  return read;
}
