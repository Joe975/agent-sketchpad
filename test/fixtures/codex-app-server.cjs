// Fake `codex app-server`. The instruction picks what the turn does: [app NAME] asks to control
// an app twice, as the real one does, [form] asks something a yes/no cannot answer, [fail] fails,
// [crash] exits, [git] and [edit] ask to leave the sandbox. Replies say what was accepted.
const assert = require('node:assert/strict');
const readline = require('node:readline');

const put = (message) => console.log(JSON.stringify(message));
const threadId = `thread-${process.pid}`;
const turn = { id: 'turn-1', status: 'inProgress', error: null };
let thread = threadId;
let questionId = 0;
const waiting = new Map();
let interrupted = false;

function request(method, params) {
  const id = `q${++questionId}`;
  put({ id, method, params: { threadId: thread, turnId: turn.id, ...params } });
  return new Promise((resolve) => waiting.set(id, resolve));
}
const ask = (params) => request('mcpServer/elicitation/request', { serverName: 'node_repl', mode: 'form',
  requestedSchema: { type: 'object', properties: {} }, ...params });
const askApp = (app) => ask({ message: `Allow Codex to use ${app}?`, _meta: { connector_id: 'computer-use', connector_name: 'Computer Use',
  persist: ['session', 'always'], tool_params: { app: `${app}.exe` }, tool_params_display: [{ name: 'app', display_name: 'App', value: app }] } });
const item = (value, id = thread) => put({ method: 'item/completed', params: { threadId: id, turnId: turn.id, item: value } });
const complete = (status, error = null) => put({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status, error } } });

async function run({ input, model, effort }) {
  const text = input[0].text;
  const image = input[1]?.type === 'localImage' ? ' image' : '';
  if (text.includes('[crash]')) process.exit(3);
  // A dropped connection that Codex retries by itself is not a failed turn.
  put({ method: 'error', params: { threadId: thread, turnId: turn.id, willRetry: true, error: { message: 'stream dropped' } } });
  if (text.includes('[fail]')) return complete('failed', { message: 'Usage limit reached' });
  item({ type: 'commandExecution', command: 'echo hi' });
  item({ type: 'agentMessage', text: 'from a helper' }, 'other-thread');
  put({ method: 'turn/completed', params: { threadId: 'other-thread', turn: { ...turn, status: 'completed' } } });
  put({ method: 'thread/tokenUsage/updated', params: { threadId: thread, turnId: turn.id, tokenUsage: { last: { inputTokens: 1234 }, total: { inputTokens: 9999 }, modelContextWindow: 200000 } } });
  const app = /\[app (\w+)\]/.exec(text)?.[1];
  const answers = [];
  if (app) answers.push((await askApp(app)).action, (await askApp(app)).action);
  if (text.includes('[form]')) {
    answers.push((await ask({ message: 'Your name?', requestedSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } })).action);
  }
  if (text.includes('[git')) {
    answers.push((await request('item/commandExecution/requestApproval', { itemId: 'c1', cwd: process.cwd(), reason: 'Git is read-only here',
      command: '"C:/Program Files/pwsh.exe" -Command \'' + (/\[git (.+?)\]/.exec(text)?.[1] ?? 'git commit -m x') + '\'', availableDecisions: ['accept', 'cancel'] })).decision);
  }
  if (text.includes('[edit]')) {
    const change = { id: 'e1', type: 'fileChange', changes: [{ path: 'C:/other/a.txt', kind: { type: 'update' }, diff: '+hello' }] };
    put({ method: 'item/started', params: { threadId: thread, turnId: turn.id, item: change } });
    answers.push((await request('item/fileChange/requestApproval', { itemId: 'e1' })).decision);
    answers.push((await request('item/fileChange/requestApproval', { itemId: 'unknown' })).decision);
  }
  if (interrupted) return complete('interrupted');
  item({ type: 'agentMessage', text: `${answers.join(',') || 'done'}${image} ${model ?? ''} ${effort ?? ''}`.trim() });
  complete('completed');
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { method, id, params, result: reply } = JSON.parse(line);
  if (!method) return waiting.get(id)(reply);
  if (method === 'initialized') return undefined;
  if (method === 'thread/start' || method === 'thread/resume') {
    if (method === 'thread/resume') thread = params.threadId;
    const readOnly = params.sandbox === 'read-only';
    if (!readOnly) assert.equal(params.sandbox, 'workspace-write');
    assert.equal(params.approvalsReviewer, 'user');
    assert.equal(params.approvalPolicy.granular.mcp_elicitations, true);
    assert.equal(params.approvalPolicy.granular.sandbox_approval, !readOnly, 'a read-only run may not leave the sandbox');
    assert.deepEqual(params.config['sandbox_workspace_write.writable_roots'].slice(1), ['C:/shared']);
    return put({ id, result: { thread: { id: thread } } });
  }
  if (method === 'turn/start') {
    put({ id, result: { turn } });
    return run(params);
  }
  if (method === 'turn/interrupt') {
    assert.equal(params.turnId, turn.id);
    interrupted = true;
  }
  return put({ id, result: {} });
});
process.stdin.on('end', () => process.exit(0));
