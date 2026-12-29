import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { startAntigravityAcp } from './antigravity-acp.js';
import { buildCatalog } from './models.js';
import { spawnJsonl } from './proc.js';
import { summarizeTool } from './summarize.js';
import { resolveCommand } from './resolve-command.js';

export function buildAntigravityArgs({ resumeId, model, effort, addDirs = [] }) {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
  if (resumeId) args.push('--conversation', resumeId);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  for (const dir of addDirs) args.push('--add-dir', dir);
  return args;
}

export function parseAntigravityLine(obj) {
  switch (obj.event) {
    case 'init':
      return obj.conversation_id ? [{ type: 'session', agentSessionId: obj.conversation_id }] : [];
    case 'step_update': {
      const step = obj.step_update;
      if (step?.step_type === 'agent_response' && step.text_delta?.trim()) {
        return [{ type: 'text', text: step.text_delta }];
      }
      if (step?.step_type !== 'tool' || !['DONE', 'ERROR'].includes(step.state)) return [];
      const info = step.tool_info;
      const name = step.tool_name || info?.name;
      if (!name) return [];
      const input = info?.parameters;
      const detail = name === 'run_command' && input?.CommandLine
        ? summarizeTool('shell', { command: input.CommandLine })
        : summarizeTool(name, input);
      const denied = /permission|denied/i.test(info?.error?.type ?? '')
        || /permission check failed|denied permission/i.test(info?.error?.message ?? '');
      const type = denied ? 'denied' : 'tool';
      return [{ type, name, detail }];
    }
    case 'result': {
      const result = obj.result;
      if (!result) return [];
      const events = [];
      if (result.conversation_id) events.push({ type: 'session', agentSessionId: result.conversation_id });
      // Headless agy can return SUCCESS with an empty response after denying a tool confirmation.
      if (result.status === 'SUCCESS' && !result.response?.trim() && result.denied_actions?.length) {
        events.push({ type: 'result', isError: true,
          text: 'Antigravity stopped because a tool needed approval it could not request from Sketchpad.' });
        return events;
      }
      const isError = result.status !== 'SUCCESS';
      if (isError && result.error) events.push({ type: 'error', message: result.error });
      events.push({ type: 'result', text: result.response || null, isError });
      return events;
    }
    default:
      return [];
  }
}

export function parseAntigravityModels(output) {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = /^([\w.-]+)(?:\t+| {2,})(\S.*)$/.exec(line.trimEnd());
    // The CLI gives each model/effort combination its own selectable ID.
    return match ? [{ id: match[1], label: match[2], efforts: [] }] : [];
  });
}

function loadModels(command) {
  return new Promise((resolve) => {
    const run = resolveCommand(command);
    execFile(run.file, [...run.args, 'models'], { windowsHide: true, timeout: 15_000 }, (error, stdout) => {
      resolve(error ? [] : parseAntigravityModels(stdout));
    });
  });
}

// Plan mode asks before every shell command, even a read, and a refusal ends the turn.
const READ_ONLY_NOTE = 'In this session every shell command is refused, and one refusal ends your turn with no reply. Do not run commands, git included. Use your file viewing and search tools only, on the files listed below, and write no plan file: your reply is the plan.';
const MAX_LISTED = 400;

/** Files and recent commits, because Antigravity can only list a folder through the shell. */
export function projectListing(cwd) {
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  }).split('\n').filter(Boolean);
  try {
    const all = git('ls-files', '--cached', '--others', '--exclude-standard');
    const files = all.length > MAX_LISTED ? all.filter((file) => file.split('/').length <= 2).slice(0, MAX_LISTED) : all;
    const more = files.length < all.length ? ` (${files.length} of ${all.length}; the rest are deeper or left out)` : '';
    let commits = [];
    try { commits = git('log', '--oneline', '-15'); } catch { /* no commits yet */ }
    return [`Files in ${cwd}${more}:`, ...files, '', 'Recent commits:', ...commits].join('\n');
  } catch {
    return [`Files in ${cwd}:`, ...fs.readdirSync(cwd).slice(0, MAX_LISTED)].join('\n');
  }
}

export function createAntigravityAdapter(cfg) {
  const command = cfg.command || 'agy';
  let catalogPromise;
  return {
    id: 'antigravity',
    imageMode: 'path',
    canLead: () => cfg.acp !== false,
    catalog() {
      catalogPromise ??= (cfg.models ? Promise.resolve(cfg.models) : loadModels(command)).then(buildCatalog);
      return catalogPromise;
    },
    start(options) {
      const { prompt, cwd, addDirs, resumeId, onEvent } = options;
      const model = options.model || cfg.model;
      const effort = options.effort || cfg.effort;
      if (cfg.acp !== false) {
        return startAntigravityAcp({ ...options, command, model, effort,
          ...(options.readOnly ? { mode: 'plan', prompt: `${prompt}\n\n${READ_ONLY_NOTE}\n\n${projectListing(cwd)}` } : { mode: cfg.mode }) });
      }
      if (options.readOnly) throw new Error('Planning a scheduled task needs Antigravity in ACP mode.');
      // The stream-json mode has no way to add system instructions, which a /goal message needs.
      if (options.systemContext) throw new Error('Goals need Antigravity in ACP mode.');
      const args = buildAntigravityArgs({ resumeId, model, effort, addDirs });
      const stdinText = JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n';
      return spawnJsonl({ command, args, cwd, stdinText, parse: parseAntigravityLine, onEvent });
    },
  };
}
