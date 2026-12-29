import path from 'node:path';
import { startCodexAppServer } from './codex-app-server.js';
import { spawnJsonl } from './proc.js';
import { loadCodexModels, buildCatalog } from './models.js';

/** Map one line from `codex exec --json` to normalized events. */
export function parseCodexLine(obj) {
  switch (obj.type) {
    case 'thread.started':
      return [{ type: 'session', agentSessionId: obj.thread_id }];
    case 'item.completed': {
      const item = obj.item ?? {};
      if (item.type === 'agent_message') return item.text?.trim() ? [{ type: 'text', text: item.text }] : [];
      if (item.type === 'reasoning') return [];
      if (item.type === 'command_execution') return [{ type: 'tool', name: 'shell', detail: String(item.command ?? '') }];
      if (item.type === 'file_change') {
        const files = (item.changes ?? []).map((c) => c.path).filter(Boolean).map((p) => path.basename(p));
        return [{ type: 'tool', name: 'edit', detail: files.join(', ') }];
      }
      return [{ type: 'tool', name: item.type ?? 'item', detail: '' }];
    }
    case 'turn.completed':
      // Codex has no separate final-result text; the run manager uses the last agent message.
      return [
        ...(Number.isFinite(obj.usage?.input_tokens) ? [{ type: 'usage', used: obj.usage.input_tokens }] : []),
        { type: 'result', text: null, isError: false },
      ];
    case 'turn.failed':
      return [{ type: 'error', message: obj.error?.message ?? 'Codex turn failed' }];
    case 'error':
      return [{ type: 'error', message: obj.message ?? 'Codex error' }];
    default:
      return [];
  }
}

const toml = (s) => JSON.stringify(s); // TOML basic strings accept JSON string escapes

/**
 * Codex ignores developer_instructions on resume, but its /goal reads the whole message and
 * writes the objective itself, so Sketchpad's context can follow the command.
 */
export function codexMessage(prompt, systemContext) {
  return systemContext ? `${prompt}\n\n${systemContext}` : prompt;
}

export function buildCodexArgs({ resumeId, sandbox = 'workspace-write', model, effort, addDirs = [], imagePath }) {
  // `exec resume` takes no -s/--add-dir, so set both through config overrides.
  const args = ['exec'];
  if (resumeId) args.push('resume');
  args.push('--json', '--skip-git-repo-check', '-c', `sandbox_mode=${toml(sandbox)}`);
  if (addDirs.length) args.push('-c', `sandbox_workspace_write.writable_roots=[${addDirs.map(toml).join(',')}]`);
  if (model) args.push('-m', model);
  if (effort) args.push('-c', `model_reasoning_effort=${toml(effort)}`);
  if (imagePath) args.push('-i', imagePath);
  if (resumeId) args.push(resumeId);
  args.push('-');
  return args;
}

export function createCodexAdapter(cfg) {
  let catalogPromise = null;
  return {
    id: 'codex',
    imageMode: 'attached',
    // Goal turns run on `codex exec`, which would need the run's secret on its command line.
    canLead: ({ goal }) => cfg.appServer !== false && !goal,
    // Ask the installed CLI which models it offers; cached after the first call.
    catalog() {
      catalogPromise ??= (cfg.models ? Promise.resolve(cfg.models) : loadCodexModels(cfg.command || 'codex')).then(buildCatalog);
      return catalogPromise;
    },
    start({ prompt, systemContext, cwd, addDirs: runDirs = [], resumeId, imagePath, model: pickedModel, effort: pickedEffort, readOnly, helpers, onEvent, requestApproval }) {
      const sandbox = readOnly ? 'read-only' : cfg.sandbox;
      const addDirs = [...runDirs, ...(cfg.writableDirs ?? [])];
      const model = pickedModel || cfg.model;
      const effort = pickedEffort || cfg.effort;
      // Only `codex exec` reads /goal from the message, so goal turns stay on it.
      if (cfg.appServer !== false && !/^\/goal\b/.test(prompt)) {
        return startCodexAppServer({ command: cfg.command || 'codex', args: cfg.appServerArgs, prompt: codexMessage(prompt, systemContext),
          cwd, addDirs, resumeId, imagePath, sandbox, model, effort, helpers, onEvent, requestApproval });
      }
      const args = buildCodexArgs({ resumeId, sandbox, model, effort, addDirs, imagePath });
      return spawnJsonl({ command: cfg.command || 'codex', args, cwd, stdinText: codexMessage(prompt, systemContext), parse: parseCodexLine, onEvent });
    },
  };
}
