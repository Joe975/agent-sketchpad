import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');

export const DEFAULTS = {
  port: 8830,
  host: '0.0.0.0',
  dataDir: path.join(ROOT, 'data'),
  // Working folder for the scratch project. null = data/scratch, or outside this repo if data/ is inside it.
  scratchDir: null,
  tabletTls: null,
  // How prompts refer to the person sending ("Sam sent this from the tablet"). null = "The user".
  userName: null,
  // Shown on the hardware widget.
  machineName: os.hostname(),
  // Folders whose git repos show up as projects.
  projectRoots: [],
  // Extra project folders: [{ "name": "...", "dir": "..." }]
  extraProjects: [],
  agents: {
    // permissionMode null = use your Claude Code settings (defaultMode, autoMode rules), like any other session.
    claude: { enabled: true, label: 'Claude Code', command: 'claude', permissionMode: null, model: null },
    // writableDirs: folders Codex may write to besides the project, without asking.
    codex: { enabled: true, label: 'Codex', command: 'codex', sandbox: 'workspace-write', writableDirs: [], model: null },
    // mode: ACP session mode (default | accept-edits | auto | plan); null keeps Antigravity's 'default', which asks for everything.
    antigravity: { enabled: false, label: 'Antigravity CLI', command: 'agy', mode: 'auto', model: null },
    echo: { enabled: false, label: 'Echo (test)', delayMs: 300 },
  },
  // Where helper chats get their own copies (git worktrees) of a project. null: data/worktrees.
  helperWorktreeDir: null,
  approvalTimeoutSec: 600,
  // Optional hardware monitor (see docs/INTEGRATIONS.md). null = built-in CPU and RAM sampler, no GPU.
  hardwareMonitorUrl: null,
  // Optional subscription usage readout (see docs/INTEGRATIONS.md). Off unless snapshot is set.
  subscriptionUsage: { snapshot: null, refreshCommand: null },
  // The main chat above the projects. planTime: local HH:MM for the daily plan, or null for none, because each plan uses some of your quota. agent: null picks the first that supports it.
  mainChat: { enabled: true, planTime: null, agent: null },
};

const OUTSIDE_SCRATCH = path.join(process.env.LOCALAPPDATA || os.homedir(), 'agent-sketchpad', 'scratch');

/**
 * The scratch project's folder. Agents read instructions (CLAUDE.md, AGENTS.md) and run git from the
 * folders above where they work, so scratch must not sit inside this repo.
 */
export function scratchDir(config, { outside = OUTSIDE_SCRATCH } = {}) {
  if (config.scratchDir) return path.resolve(config.scratchDir);
  const inData = path.resolve(config.dataDir, 'scratch');
  const rel = path.relative(ROOT, inData);
  return rel.startsWith('..') || path.isAbsolute(rel) ? inData : outside;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra ?? {})) {
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

/** The config file's contents. Windows tools often save it with a byte order mark, which JSON.parse rejects. */
export function parseConfig(text, file) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    const hint = /escaped character|Unicode escape/i.test(error.message) ? ' Use forward slashes in Windows paths, for example "C:/Users/sam/code".' : '';
    throw new Error(`${file} is not valid JSON: ${error.message}.${hint}`, { cause: error });
  }
}

/** Defaults, then sketchpad.config.json (if present), then overrides. */
export function loadConfig({ file = path.join(ROOT, 'sketchpad.config.json'), overrides = {} } = {}) {
  let fromFile = {};
  if (file && fs.existsSync(file)) fromFile = parseConfig(fs.readFileSync(file, 'utf8'), file);
  return deepMerge(deepMerge(DEFAULTS, fromFile), overrides);
}
