import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { onlyCommits, powershellScript } from './git-commits.js';
import { HELPER_SERVER } from '../helper-tools.js';
import { killTree } from './proc.js';
import { commandLine } from './resolve-command.js';

const CLOSE_TIMEOUT_MS = 2000;
const REQUEST_TIMEOUT_MS = 60_000;
const CANCELLED = { action: 'cancel', content: null, _meta: null };
const DECLINED = { action: 'decline', content: null, _meta: null };

// Work inside the sandbox never asks. A command or edit that needs to leave it (Git writes, for one:
// Codex keeps .git read-only) goes to the tablet, as do requests from tools, such as controlling an app.
// Read-only runs have nobody to ask, so they may not leave the sandbox at all.
const approvalPolicy = (sandbox) => ({
  granular: { mcp_elicitations: true, rules: false, sandbox_approval: sandbox !== 'read-only', request_permissions: false, skill_approval: false },
});

/** Map a finished app-server item to normalized events, matching parseCodexLine. */
export function codexItemEvents(item = {}) {
  switch (item.type) {
    case 'agentMessage':
      return item.text?.trim() ? [{ type: 'text', text: item.text }] : [];
    case 'userMessage':
    case 'reasoning':
    case 'hookPrompt':
      return [];
    case 'commandExecution':
      return [{ type: 'tool', name: 'shell', detail: String(item.command ?? '') }];
    case 'fileChange':
      return [{ type: 'tool', name: 'edit', detail: (item.changes ?? []).map((c) => c.path).filter(Boolean).map((p) => path.basename(p)).join(', ') }];
    case 'mcpToolCall':
      return [{ type: 'tool', name: item.tool ?? 'tool', detail: String(item.arguments?.title ?? '') }];
    case 'webSearch':
      return [{ type: 'tool', name: 'web_search', detail: String(item.query ?? '') }];
    default:
      return [{ type: 'tool', name: item.type ?? 'item', detail: '' }];
  }
}

/**
 * What to ask the tablet for one elicitation, or null when a yes/no answer cannot satisfy it.
 * `app` is set only for "may Codex use this app", which Codex itself offers to remember.
 */
export function elicitationRequest({ mode, message, serverName, requestedSchema, _meta: meta } = {}) {
  if (mode !== 'form' || requestedSchema?.required?.length) return null;
  const params = meta?.tool_params;
  const isApp = meta?.connector_id === 'computer-use' && typeof params?.app === 'string' && params.app.trim()
    && Object.keys(params).length === 1 && meta.persist?.includes('always');
  if (isApp) {
    const label = meta.tool_params_display?.find((p) => p.name === 'app')?.value || params.app;
    return { toolName: 'Screen control', input: params, detail: message, app: { id: params.app.trim().toLowerCase(), label } };
  }
  const input = params ?? {};
  const detail = [message, Object.keys(input).length ? JSON.stringify(input, null, 2) : ''].filter(Boolean).join('\n\n');
  return { toolName: meta?.connector_name || serverName || 'tool', input, detail, once: true };
}

const why = (reason) => (reason ? `Codex says: ${reason}` : '');

/**
 * What to ask the tablet before a command runs outside the sandbox, or null when there is no command to show.
 * Always allow is offered only for commits in the project's own repo.
 */
export function commandRequest({ kind = 'command', command, cwd, reason, additionalPermissions, networkApprovalContext: network } = {}, projectDir = null) {
  if (kind !== 'command' || !command?.trim()) return null;
  const script = powershellScript(command);
  const commits = Boolean(script && projectDir && !network && !additionalPermissions && onlyCommits(script, { cwd, projectDir }));
  const about = [
    cwd && `Folder: ${cwd}`,
    network && `Network: ${network.protocol} ${network.host}`,
    additionalPermissions && `Extra access: ${JSON.stringify(additionalPermissions)}`,
    why(reason),
  ].filter(Boolean).join('\n');
  const detail = [script ?? command, about].filter(Boolean).join('\n\n');
  return { toolName: 'a command outside its sandbox', input: { command, cwd }, detail, once: !commits, commits };
}

/** The same for an edit. `changes` come from the item the request points at; without them there is nothing to judge. */
export function fileChangeRequest({ reason, grantRoot } = {}, changes = []) {
  if (!changes.length) return null;
  const files = changes.map(({ path: file, kind, diff }) => (
    `${kind?.type ?? 'update'} ${file}${kind?.move_path ? ` -> ${kind.move_path}` : ''}\n${diff ?? ''}`.trim()));
  const about = [grantRoot && `Asks to write anywhere in: ${grantRoot}`, why(reason)].filter(Boolean).join('\n');
  const detail = [...files, about].filter(Boolean).join('\n\n');
  return { toolName: 'an edit outside its sandbox', input: { files: changes.map((c) => c.path) }, detail, once: true };
}

/** Run one Codex turn over `codex app-server`, which can pass questions on where `codex exec` refuses them. */
export function startCodexAppServer({ command, args = ['app-server'], prompt, cwd, addDirs = [], resumeId, imagePath, sandbox = 'workspace-write', model, effort, helpers = null, onEvent, requestApproval }) {
  const run = commandLine(command, [...args]);
  const child = spawn(run.file, run.args, { ...run.options, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  const questions = new Map(); // request id -> the answer that means "stopped"
  const edits = new Map(); // item id -> changes, until the edit is finished
  let nextId = 0;
  let threadId;
  let turnId;
  let stderr = '';
  let cancelled = false;
  let stopped = false;
  let disconnected;
  let cancelTimer;
  let finishTurn;
  const turnDone = new Promise((resolve, reject) => { finishTurn = { resolve, reject }; });
  turnDone.catch(() => {});

  function disconnect(error) {
    disconnected ??= error;
    for (const { reject } of pending.values()) reject(disconnected);
    pending.clear();
    finishTurn.reject(disconnected);
  }

  const exited = new Promise((resolve) => {
    child.once('exit', (code) => {
      const why = stderr.trim().split('\n').slice(-3).join('\n');
      disconnect(new Error(`Codex exited before replying (code ${code ?? 'unknown'}).${why ? `\n${why}` : ''}`));
      resolve();
    });
    child.once('error', (error) => {
      disconnect(new Error(`Could not start Codex: ${error.message}`));
      resolve();
    });
  });
  child.stdin.on('error', disconnect);
  child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-8000); });

  function send(message) {
    if (!stopped && !disconnected) child.stdin.write(JSON.stringify(message) + '\n');
  }

  async function request(method, params) {
    if (disconnected) throw disconnected;
    if (cancelled) throw new Error('Stopped');
    const id = ++nextId;
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timeout = setTimeout(() => reject(new Error(`Codex did not answer ${method}.`)), REQUEST_TIMEOUT_MS);
        send({ id, method, params });
      });
    } finally {
      clearTimeout(timeout);
      pending.delete(id);
    }
  }

  function answer(id, result) {
    if (questions.delete(id)) send({ id, result });
  }

  async function elicitation(params) {
    if (cancelled) return CANCELLED;
    const ask = elicitationRequest(params);
    const name = ask?.app?.label ?? ask?.toolName ?? params?.serverName ?? 'tool';
    if (!ask || !requestApproval) {
      onEvent({ type: 'denied', name, detail: 'Codex asked for something the tablet cannot answer.' });
      return DECLINED;
    }
    const { allow } = await requestApproval(ask);
    if (cancelled) return CANCELLED;
    if (!allow) {
      onEvent({ type: 'denied', name, detail: ask.detail });
      return DECLINED;
    }
    // Codex keeps no record: the tablet's own rule answers next time and can be removed there.
    return { action: 'accept', content: {}, _meta: null };
  }

  /** Ask about leaving the sandbox. Codex is never told to remember an Allow; the only lasting one is Sketchpad's own rule for commits. */
  async function leaveSandbox(ask) {
    if (cancelled) return { decision: 'cancel' };
    const { allow } = ask && requestApproval ? await requestApproval(ask) : { allow: false };
    if (cancelled) return { decision: 'cancel' };
    if (!allow) onEvent({ type: 'denied', name: ask?.toolName ?? 'sandbox', detail: ask?.detail ?? 'Codex asked for something the tablet cannot show.' });
    return { decision: allow ? 'accept' : 'decline' };
  }

  function serverRequest({ id, method, params }) {
    if (method === 'mcpServer/elicitation/request') {
      questions.set(id, CANCELLED);
      elicitation(params).catch(() => DECLINED).then((result) => answer(id, result));
    } else if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) {
      questions.set(id, { decision: 'cancel' });
      const ask = method === 'item/fileChange/requestApproval' ? fileChangeRequest(params, edits.get(params?.itemId)) : commandRequest(params, cwd);
      leaveSandbox(ask).catch(() => ({ decision: 'decline' })).then((result) => answer(id, result));
    } else {
      send({ id, error: { code: -32601, message: 'Method not supported by Sketchpad' } });
    }
  }

  function notification(method, params) {
    // Helpers can ask to edit too, so note the changes on every thread.
    if (params?.item?.type === 'fileChange') {
      if (method === 'item/started') edits.set(params.item.id, params.item.changes);
      else if (method === 'item/completed') edits.delete(params.item.id);
    }
    // Helper agents report on their own threads; only this conversation goes in the log.
    if (!threadId || params?.threadId !== threadId) return;
    if (method === 'turn/completed') finishTurn.resolve(params.turn);
    if (cancelled) return;
    if (method === 'item/completed') {
      for (const event of codexItemEvents(params.item)) onEvent(event);
    } else if (method === 'thread/tokenUsage/updated') {
      const { last, modelContextWindow } = params.tokenUsage ?? {};
      if (Number.isFinite(last?.inputTokens)) {
        onEvent({ type: 'usage', used: last.inputTokens, ...(modelContextWindow && { window: modelContextWindow }) });
      }
    }
  }

  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.method && message.id != null) serverRequest(message);
    else if (message.method) notification(message.method, message.params);
    else if (pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      if (message.error) reject(new Error(message.error.message || 'Codex request failed.'));
      else resolve(message.result);
    }
  });

  const done = (async () => {
    try {
      await request('initialize', {
        clientInfo: { name: 'sketchpad', title: 'Sketchpad', version: '0.1.0' },
        capabilities: { experimentalApi: true }, // the granular approval policy needs this
      });
      send({ method: 'initialized' });
      const config = {};
      if (addDirs.length) config['sandbox_workspace_write.writable_roots'] = addDirs;
      if (effort) config.model_reasoning_effort = effort;
      if (helpers) {
        config[`mcp_servers.${HELPER_SERVER}`] = {
          command: process.execPath, args: [helpers.mcpScript], default_tools_approval_mode: 'approve',
          env: { SKETCHPAD_CHATS_URL: helpers.url, SKETCHPAD_CHATS_SECRET: helpers.secret },
        };
      }
      const settings = { cwd, sandbox, approvalPolicy: approvalPolicy(sandbox), approvalsReviewer: 'user', config, ...(model && { model }) };
      const { thread } = resumeId
        ? await request('thread/resume', { ...settings, threadId: resumeId, excludeTurns: true })
        : await request('thread/start', settings);
      threadId = thread.id;
      onEvent({ type: 'session', agentSessionId: threadId });
      const input = [{ type: 'text', text: prompt }];
      if (imagePath) input.push({ type: 'localImage', path: imagePath });
      const started = await request('turn/start', { threadId, input, ...(model && { model }), ...(effort && { effort }) });
      turnId = started.turn.id;
      const turn = await turnDone;
      if (cancelled) return { code: 0, cancelled };
      const ok = turn.status === 'completed';
      if (ok) onEvent({ type: 'result', text: null, isError: false }); // the run manager uses the last agent message
      else onEvent({ type: 'error', message: turn.error?.message ?? `Codex stopped (${turn.status}).` });
      return { code: ok ? 0 : 1, cancelled };
    } catch (error) {
      if (!cancelled) onEvent({ type: 'error', message: error.message });
      return { code: 1, cancelled };
    } finally {
      stopped = true;
      clearTimeout(cancelTimer);
      child.stdin.end();
      let closeTimer;
      await Promise.race([exited, new Promise((resolve) => {
        closeTimer = setTimeout(() => {
          if (cancelled) killTree(child);
          else child.kill(); // not the tree: work the agent left running should outlive the reply
          resolve();
        }, CLOSE_TIMEOUT_MS);
      })]);
      clearTimeout(closeTimer);
      lines.close();
      child.stdout.destroy();
      child.stderr.destroy();
    }
  })();

  return {
    cancel() {
      if (stopped || cancelled) return;
      for (const [id, stoppedAnswer] of [...questions]) answer(id, stoppedAnswer);
      if (turnId) send({ id: ++nextId, method: 'turn/interrupt', params: { threadId, turnId } });
      cancelled = true;
      cancelTimer = setTimeout(() => {
        killTree(child);
        disconnect(new Error('Stopped'));
      }, CLOSE_TIMEOUT_MS);
    },
    done,
  };
}
