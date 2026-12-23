import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { HELPER_SERVER } from '../helper-tools.js';
import { killTree } from './proc.js';
import { summarizeTool } from './summarize.js';
import { commandLine } from './resolve-command.js';

const CANCELLED = { outcome: 'cancelled' };
const CLOSE_TIMEOUT_MS = 2000;
const READ_KINDS = new Set(['read', 'search']);
const MAX_READ_ONLY_REFUSALS = 4;
const REFUSED = 'That request was refused because this session is read-only. Carry on without it, using what you can read, and finish your reply in the form you were asked for.';

export function startAntigravityAcp({ command, prompt, systemContext, cwd, addDirs = [], resumeId, mode, model, effort, readOnly = false, helpers = null, onEvent, requestApproval }) {
  const run = commandLine(command, ['acp']);
  const child = spawn(run.file, run.args, { ...run.options, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  const pendingPermissions = new Set();
  const tools = new Map();
  let nextId = 0;
  let sessionId;
  let cancelled = false;
  let cancelTimer;
  let stopped = false;
  let disconnected;
  let prompting = false;
  let reply = '';
  let deniedTool = false;
  let replyAtDenial = '';

  function disconnect(error) {
    disconnected ??= error;
    for (const { reject } of pending.values()) reject(disconnected);
    pending.clear();
  }

  const exited = new Promise((resolve) => {
    child.once('exit', (code) => {
      disconnect(new Error(`Antigravity exited before replying (code ${code ?? 'unknown'}).`));
      resolve();
    });
    child.once('error', (error) => {
      disconnect(new Error(`Could not start Antigravity: ${error.message}`));
      resolve();
    });
  });
  child.stdin.on('error', disconnect);
  child.stderr.resume();

  function send(message) {
    if (!stopped && !disconnected) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  function answerPermission(id, outcome) {
    if (pendingPermissions.delete(id)) send({ id, result: { outcome } });
  }

  async function request(method, params, timeoutMs = 15_000) {
    if (disconnected) throw disconnected;
    if (cancelled) throw new Error('Stopped');
    const id = ++nextId;
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        if (timeoutMs) timeout = setTimeout(() => reject(new Error(`Antigravity did not answer ${method}.`)), timeoutMs);
        send({ id, method, params });
      });
    } finally {
      clearTimeout(timeout);
      pending.delete(id);
    }
  }

  async function permission({ sessionId: requestedSession, toolCall, options } = {}) {
    if (!prompting || cancelled || requestedSession !== sessionId || !toolCall?.toolCallId || !Array.isArray(options)) return CANCELLED;
    const allow = options.find((option) => option?.kind === 'allow_once' && typeof option.optionId === 'string');
    const deny = options.find((option) => option?.kind === 'reject_once' && typeof option.optionId === 'string');
    if (!allow || !requestApproval) return CANCELLED;

    const tool = { ...tools.get(toolCall.toolCallId), ...toolCall };
    const input = tool.rawInput ?? tool.args;
    const detail = [tool.title, input == null ? '' : JSON.stringify(input, null, 2)].filter(Boolean).join('\n\n');
    if (!detail) return CANCELLED;
    // Plan mode also asks before reading outside the project or in .git. Looking is what a read-only run is for.
    // The helper tools are Sketchpad's own, and the server checks each call.
    const own = helpers && tool.name === 'call_mcp_tool' && input?.ServerName === HELPER_SERVER;
    const { allow: approved } = own || (readOnly && READ_KINDS.has(tool.kind)) ? { allow: true } : await requestApproval({ toolName: tool.name || tool.kind || 'tool', input, detail });
    if (cancelled || stopped || disconnected) return CANCELLED;
    if (!approved) {
      deniedTool = true;
      replyAtDenial = reply;
      onEvent({ type: 'denied', name: tool.name || tool.kind || 'tool', detail: tool.title || 'Permission denied' });
    }
    const selected = approved ? allow : deny;
    return selected ? { outcome: 'selected', optionId: selected.optionId } : CANCELLED;
  }

  function update(params) {
    if (!prompting || cancelled || params?.sessionId !== sessionId) return;
    const event = params.update;
    if (event?.sessionUpdate === 'agent_message_chunk' && event.content?.type === 'text' && typeof event.content.text === 'string') {
      reply += event.content.text;
      if (event.content.text.trim()) onEvent({ type: 'text', text: event.content.text });
    }
    if (['tool_call', 'tool_call_update'].includes(event?.sessionUpdate) && event.toolCallId) {
      const tool = { ...tools.get(event.toolCallId), ...event };
      if (['completed', 'failed'].includes(event.status)) {
        const input = tool.rawInput ?? tool.args;
        onEvent({ type: 'tool', name: tool.name || tool.kind || 'Tool', detail: tool.title || summarizeTool(tool.name, input) });
        tools.delete(tool.toolCallId);
      } else tools.set(tool.toolCallId, tool);
    }
  }

  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message?.jsonrpc !== '2.0') return;
    if (message.method === 'session/request_permission' && message.id != null) {
      pendingPermissions.add(message.id);
      permission(message.params).catch(() => CANCELLED).then((outcome) => answerPermission(message.id, outcome));
    } else if (message.method && message.id != null) {
      send({ id: message.id, error: { code: -32601, message: 'Method not supported by Sketchpad' } });
    } else if (message.method === 'session/update') {
      update(message.params);
    } else if (pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      if (message.error) reject(new Error(message.error.message || 'Antigravity request failed.'));
      else resolve(message.result);
    }
  });

  const done = (async () => {
    try {
      const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'Sketchpad', version: '0.1.0' } });
      if (init.protocolVersion !== 1) throw new Error('This version of Antigravity uses an unsupported ACP protocol.');
      const capabilities = init.agentCapabilities;
      const sessionCapabilities = capabilities?.sessionCapabilities;
      const params = { cwd, mcpServers: helpers ? [{
        name: HELPER_SERVER, command: process.execPath, args: [helpers.mcpScript],
        env: [{ name: 'SKETCHPAD_CHATS_URL', value: helpers.url }, { name: 'SKETCHPAD_CHATS_SECRET', value: helpers.secret }],
      }] : [] };
      if (sessionCapabilities?.additionalDirectories) params.additionalDirectories = addDirs;
      if (resumeId) params.sessionId = resumeId;
      if (systemContext) {
        if (!capabilities?._meta?.antigravity?.systemPrompt?.append) throw new Error('This version of Antigravity cannot take Sketchpad instructions alongside a goal.');
        params._meta = { antigravity: { systemPrompt: { append: systemContext } } };
      }
      const method = resumeId ? (sessionCapabilities?.resume ? 'session/resume' : 'session/load') : 'session/new';
      if (method === 'session/load' && !capabilities?.loadSession) throw new Error('Antigravity cannot reopen this conversation.');
      const session = await request(method, params);
      sessionId = session.sessionId ?? resumeId;
      if (!sessionId) throw new Error('Antigravity did not return a conversation ID.');
      onEvent({ type: 'session', agentSessionId: sessionId });
      // ACP sessions start in 'default', which asks before every command and edit.
      // Older versions without the mode keep their own default.
      const offersMode = session.modes?.availableModes?.some(({ id }) => id === mode);
      if (readOnly && !offersMode) throw new Error('This version of Antigravity has no plan mode, so it cannot plan a scheduled task.');
      if (mode && offersMode && mode !== session.modes.currentModeId) {
        await request('session/set_mode', { sessionId, modeId: mode });
      }
      if (model && model !== session.models?.currentModelId) {
        await request('session/set_model', { sessionId, modelId: model });
      }
      if (effort) {
        const option = session.configOptions?.find(({ category }) => category === 'thought_level');
        if (!option) throw new Error('Antigravity did not offer a thinking level for this conversation.');
        await request('session/set_config_option', { sessionId, configId: option.id, value: effort });
      }
      prompting = true;
      const say = (text) => request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, 0);
      let { stopReason } = await say(prompt);
      // A refusal ends the turn with no reply, and a read-only run has nobody to nudge it on.
      for (let refusals = 1; readOnly && !cancelled && deniedTool && reply === replyAtDenial && refusals <= MAX_READ_ONLY_REFUSALS; refusals++) {
        deniedTool = false;
        ({ stopReason } = await say(REFUSED));
      }
      prompting = false;
      if (cancelled) return { code: 0, cancelled };
      if (!reply.trim() && deniedTool) {
        onEvent({ type: 'result', text: 'Antigravity stopped after its tool request was denied.', isError: true });
      } else {
        const isError = stopReason !== 'end_turn';
        onEvent({ type: 'result', text: reply.trim() || (isError ? `Antigravity stopped (${stopReason}).` : null), isError });
      }
      return { code: 0, cancelled };
    } catch (error) {
      if (!cancelled) onEvent({ type: 'result', text: `Antigravity: ${error.message}`, isError: true });
      return { code: 1, cancelled };
    } finally {
      stopped = true;
      clearTimeout(cancelTimer);
      child.stdin.end();
      let closeTimer;
      await Promise.race([exited, new Promise((resolve) => {
        closeTimer = setTimeout(() => {
          if (cancelled) killTree(child);
          else child.kill();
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
      cancelled = true;
      if (prompting) send({ method: 'session/cancel', params: { sessionId } });
      for (const id of pendingPermissions) answerPermission(id, CANCELLED);
      cancelTimer = setTimeout(() => {
        killTree(child);
        disconnect(new Error('Stopped'));
      }, CLOSE_TIMEOUT_MS);
    },
    done,
  };
}
