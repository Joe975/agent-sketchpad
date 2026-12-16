const assert = require('node:assert/strict');
const readline = require('node:readline');

const put = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
let sessionId = `test-antigravity-${process.pid}`;
const update = (update) => put({ method: 'session/update', params: { sessionId, update } });
const command = `echo ${'a'.repeat(450)} the end`;
let promptId;
let pickedModel;
let pickedMode;
let cancelled = false;

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { method, id, params, result: decision } = JSON.parse(line);
  let result = {};
  switch (method) {
    case 'initialize':
      result = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, additionalDirectories: {} } } };
      break;
    case 'session/resume':
      assert.match(params.sessionId, /^test-antigravity-\d+$/);
      sessionId = params.sessionId;
      // The remaining setup is identical for a new or resumed conversation.
    case 'session/new':
      assert.equal(params.additionalDirectories.length, 1);
      pickedMode = 'default';
      result = { sessionId, models: { currentModelId: 'gemini-4-neon-high' }, modes: { currentModeId: 'default',
        availableModes: ['default', 'accept-edits', 'auto', 'plan'].map((modeId) => ({ id: modeId, name: modeId })) } };
      break;
    case 'session/set_mode':
      assert.equal(params.sessionId, sessionId);
      pickedMode = params.modeId;
      break;
    case 'session/set_model':
      pickedModel = params.modelId;
      break;
    case 'session/prompt': {
      assert.equal(pickedModel, 'gemini-4-neon-medium');
      assert.equal(pickedMode, 'auto', 'session is switched out of the ask-for-everything default mode');
      promptId = id;
      update({ sessionUpdate: 'tool_call', toolCallId: 'call', name: 'run_command', title: 'Run test command', rawInput: { CommandLine: command } });
      put({ id: 'permission', method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'call' }, options: [
        { kind: 'allow_always', optionId: 'remember' }, { kind: 'allow_once', optionId: 'run-once' },
        { kind: 'reject_once', optionId: 'skip-once' },
      ] } });
      return;
    }
    case 'session/cancel':
      cancelled = true;
      return;
    default: {
      assert.equal(id, 'permission');
      const { outcome, optionId } = decision.outcome;
      if (cancelled) {
        assert.equal(outcome, 'cancelled');
        put({ id: promptId, result: { stopReason: 'cancelled' } });
        return;
      }
      assert.equal(outcome, 'selected');
      assert.ok(['run-once', 'skip-once'].includes(optionId));
      if (optionId === 'run-once') {
        for (const text of ['Approved', ' once.']) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
      }
      put({ id: promptId, result: { stopReason: 'end_turn' } });
      return;
    }
  }
  put({ id, result });
});
