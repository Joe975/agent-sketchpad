import crypto from 'node:crypto';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { newId } from './ids.js';
import { summarizeTool } from './agents/summarize.js';
import { writeJsonAtomic } from './store.js';

const COMMAND_KEYS = ['CommandLine', 'command', 'cmd'];
const TARGET_KEYS = ['TargetFile', 'AbsolutePath', 'file_path', 'path', 'Url', 'url'];

/**
 * What an "Always allow" rule for this request would match: the exact command, the exact
 * file or URL, or (when the input names neither) every use of the tool.
 */
export function ruleScope(toolName, input) {
  const pick = (keys) => keys.map((key) => input?.[key]).find((value) => typeof value === 'string' && value.trim());
  const command = pick(COMMAND_KEYS);
  if (command) return { toolName, kind: 'command', target: command.trim() };
  const target = pick(TARGET_KEYS);
  if (target) return { toolName, kind: 'target', target: target.trim() };
  return { toolName, kind: 'tool', target: null };
}

export function describeScope({ toolName, kind, label, target }) {
  if (kind === 'app') return label ?? target;
  if (kind === 'commits') return 'Git commits and merges';
  if (kind === 'command') return 'this exact command';
  if (kind === 'target') return `${toolName} on this exact file or address`;
  return `every ${toolName} request`;
}

/**
 * Permission requests from running agents, answered on the tablet.
 * Each run gets a secret; the approval MCP server spawned by that run presents it.
 * "Always allow" saves a rule per project and agent; matching requests are allowed
 * without asking. Allowing an app to be controlled on screen always saves a rule, and that
 * one holds for the agent in every project, so each app is asked about once. Where rules cannot
 * be saved, the app is allowed for that run only. Rules live in `rulesFile` when one is given.
 * Events: 'request' (approval), 'resolved' ({ id, allow }).
 */
export class Approvals extends EventEmitter {
  /** canSaveRules(projectId): whether Always allow is offered there (it needs a page to remove rules on). null asks about rules for every project. */
  constructor({ timeoutMs = 600_000, rulesFile = null, canSaveRules = () => true } = {}) {
    super();
    this.timeoutMs = timeoutMs;
    this.canSaveRules = canSaveRules;
    this.rulesFile = rulesFile;
    this.runs = new Map(); // secret -> { runId, sessionId, turnId, agent, projectId }
    this.pendingById = new Map(); // id -> { approval, detail, resolve, timer, secret, scope }
    this.runApps = new Map(); // secret -> app ids allowed for that run only, where rules cannot be saved
    this.rules = [];
    if (rulesFile) {
      try {
        const saved = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
        if (Array.isArray(saved)) this.rules = saved;
      } catch (error) {
        if (error.code !== 'ENOENT') console.error('Could not read saved approval rules:', error);
      }
    }
  }

  registerRun(meta) {
    const secret = crypto.randomBytes(24).toString('hex');
    this.runs.set(secret, meta);
    return secret;
  }

  /** What registerRun was given for this secret, or null once the run has ended. */
  runFor(secret) {
    return this.runs.get(secret) ?? null;
  }

  /** Forget a run and deny anything it still has pending. */
  unregisterRun(secret) {
    this.runs.delete(secret);
    this.runApps.delete(secret);
    for (const [id, p] of this.pendingById) {
      if (p.secret === secret) this.resolve(id, false, 'Run ended');
    }
  }

  pending() {
    return [...this.pendingById.values()].map((p) => p.approval);
  }

  listRules() {
    return this.rules.map((rule) => ({ ...rule, description: describeScope(rule) }));
  }

  removeRule(id) {
    const before = this.rules.length;
    this.rules = this.rules.filter((rule) => rule.id !== id);
    if (this.rules.length === before) return false;
    this.#saveRules();
    return true;
  }

  #findRule(meta, scope) {
    return this.rules.find((rule) => (rule.kind === 'app' || rule.projectId === meta.projectId) && rule.agent === meta.agent
      && rule.toolName === scope.toolName && rule.kind === scope.kind && rule.target === scope.target);
  }

  #saveRules() {
    if (this.rulesFile) writeJsonAtomic(this.rulesFile, this.rules);
  }

  /**
   * `app` ({ id, label }) asks to control that app on screen. `once` never offers Always allow.
   * `commits` says the command only commits or merges in the project's repo, so a rule covers all such commands.
   * Resolves to { allow, message } once the tablet answers, a saved rule matches, or the request times out.
   */
  request({ secret, toolName, input, detail, app = null, once = false, commits = false }) {
    const meta = this.runs.get(secret);
    if (!meta) return Promise.reject(Object.assign(new Error('unknown run'), { status: 403 }));
    if (app && this.runApps.get(secret)?.has(app.id)) return Promise.resolve({ allow: true, message: 'Allowed earlier in this run' });
    const canSave = Boolean(meta.projectId) && this.canSaveRules(meta.projectId);
    let scope = null;
    if (app) scope = { toolName, kind: 'app', target: app.id, label: app.label };
    else if (canSave && commits) scope = { toolName, kind: 'commits', target: null };
    else if (canSave && !once) scope = ruleScope(toolName, input);
    if (scope && this.#findRule(meta, scope)) return Promise.resolve({ allow: true, message: 'Allowed by a saved rule' });
    const approval = {
      id: newId(),
      ...meta,
      toolName,
      detail: detail ?? summarizeTool(toolName, input, 400),
      input,
      always: scope && !app ? describeScope(scope) : null,
      alwaysLabel: scope?.kind === 'commits' ? 'Always allow Git commits' : null,
      app: app?.label ?? null,
      appRemembered: Boolean(app) && this.canSaveRules(null),
      createdAt: Date.now(),
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.resolve(approval.id, false, 'No answer from the tablet in time'), this.timeoutMs);
      this.pendingById.set(approval.id, { approval, detail, resolve, timer, secret, scope });
      this.emit('request', approval);
    });
  }

  resolve(id, allow, message, { always = false } = {}) {
    const p = this.pendingById.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pendingById.delete(id);
    const isApp = p.scope?.kind === 'app';
    // An app rule holds in every project, so it only needs the page that lists rules to exist.
    const runOnly = isApp && !this.canSaveRules(null);
    if (allow && runOnly) this.runApps.set(p.secret, (this.runApps.get(p.secret) ?? new Set()).add(p.scope.target));
    const remember = allow && p.scope && (always || isApp) && !runOnly;
    if (remember) {
      const { agent } = p.approval;
      const projectId = isApp ? null : p.approval.projectId;
      if (!this.#findRule({ projectId, agent }, p.scope)) {
        this.rules.push({ id: newId(), projectId, agent, ...p.scope, createdAt: Date.now() });
        try {
          this.#saveRules();
        } catch (error) {
          // The agent is waiting on this answer. The rule still applies until the server restarts.
          console.error('Could not save an approval rule:', error);
        }
      }
    }
    const result = { allow: Boolean(allow), message: message || (allow ? 'Approved on tablet' : 'Denied on tablet') };
    p.resolve(result);
    this.emit('resolved', { id, ...p.approval, ...result });
    // Other requests already waiting that the new rule covers are allowed too.
    if (remember) {
      for (const [otherId, other] of this.pendingById) {
        if (this.#findRule(other.approval, other.scope ?? {})) this.resolve(otherId, true, 'Allowed by a saved rule');
      }
    }
    return true;
  }
}
