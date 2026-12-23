import { execFile } from 'node:child_process';
import { commandLine } from './resolve-command.js';

// Claude Code model aliases always point at the latest model of each family.
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const CLAUDE_MODELS = [
  { id: 'fable', label: 'Fable', efforts: CLAUDE_EFFORTS },
  { id: 'opus', label: 'Opus', efforts: CLAUDE_EFFORTS },
  { id: 'sonnet', label: 'Sonnet', efforts: CLAUDE_EFFORTS },
  { id: 'haiku', label: 'Haiku', efforts: CLAUDE_EFFORTS },
];

/** Models from `codex debug models` JSON that the Codex picker lists, with their effort levels. */
export function parseCodexModels(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  return (data.models ?? [])
    .filter((m) => m.visibility === 'list')
    .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
    .map((m) => ({
      id: m.slug,
      label: m.display_name ?? m.slug,
      efforts: (m.supported_reasoning_levels ?? []).map((l) => l.effort),
    }));
}

export function loadCodexModels(command = 'codex') {
  return new Promise((resolve) => {
    const run = commandLine(command, ['debug', 'models']);
    execFile(run.file, run.args, { ...run.options, windowsHide: true, timeout: 30_000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      try {
        resolve(parseCodexModels(stdout));
      } catch {
        resolve([]);
      }
    });
  });
}

/**
 * What the pickers offer for one agent. The first entry is always "Default",
 * meaning: pass nothing and let the CLI use its own settings.
 */
export function buildCatalog(models) {
  const all = [...new Set(models.flatMap((m) => m.efforts))];
  return [{ id: '', label: 'Default', efforts: all }, ...models];
}

/**
 * Keeps an agent's model list current while the server runs for weeks. Asks the CLI again once an
 * hour, in the background, and retries sooner after a failed read, keeping the last good list.
 */
export function createCatalog(load, { now = Date.now, freshMs = 60 * 60_000, retryMs = 60_000 } = {}) {
  let models = [];
  let loaded = false;
  let expiresAt = 0;
  let pending = null;
  const refresh = () => {
    pending ??= Promise.resolve().then(load).catch(() => []).then((found) => {
      if (found.length) models = found;
      loaded = true;
      expiresAt = now() + (found.length ? freshMs : retryMs);
    }).finally(() => { pending = null; });
    return pending;
  };
  return async () => {
    if (now() >= expiresAt) {
      const refreshed = refresh();
      if (!loaded) await refreshed;
    }
    return buildCatalog(models);
  };
}

/** Throws a message if model/effort aren't offered for this catalog. '' or null means default. */
export function checkChoice(catalog, model, effort) {
  const m = catalog.find((x) => x.id === (model || ''));
  if (!m) return `Model "${model}" is not available`;
  if (effort && !m.efforts.includes(effort)) return `Effort "${effort}" is not available for ${m.label}`;
  return null;
}
