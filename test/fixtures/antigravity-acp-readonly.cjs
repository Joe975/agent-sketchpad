// An Antigravity that asks before reading .git and before a command, and stops when a command is refused.
const assert = require('node:assert/strict');
const readline = require('node:readline');

const put = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const sessionId = 'read-only';
const say = (text) => put({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const ask = (id, kind) => put({ id, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: id, kind, title: `${kind} something` },
  options: [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }] } });
let promptId;
let prompts = 0;

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { method, id, params, result } = JSON.parse(line);
  if (method === 'initialize') put({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (method === 'session/new') {
    put({ id, result: { sessionId, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] } } });
  } else if (method === 'session/set_mode') {
    assert.equal(params.modeId, 'plan');
    put({ id, result: {} });
  } else if (method === 'session/prompt') {
    promptId = id;
    prompts += 1;
    if (prompts === 1) ask('read-git', 'read');
    else {
      say(`Second try: ${/refused because this session is read-only/.test(params.prompt[0].text)}`);
      put({ id, result: { stopReason: 'end_turn' } });
    }
  } else if (id === 'read-git') {
    assert.equal(result.outcome.optionId, 'yes');
    ask('command', 'execute');
  } else if (id === 'command') {
    assert.equal(result.outcome.optionId, 'no');
    put({ id: promptId, result: { stopReason: 'end_turn' } });
  }
});
