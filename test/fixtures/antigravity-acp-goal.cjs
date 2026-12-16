// Fake `agy acp` for goal turns: checks that Sketchpad's context arrives as an appended
// system prompt and that the message is the bare /goal command, then echoes both back.
const assert = require('node:assert/strict');
const readline = require('node:readline');

const put = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const sessionId = `test-goal-${process.pid}`;
let appended = null;

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { method, id, params } = JSON.parse(line);
  let result = {};
  switch (method) {
    case 'initialize':
      result = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: {}, _meta: { antigravity: { systemPrompt: { append: true } } } } };
      break;
    case 'session/new':
      appended = params._meta?.antigravity?.systemPrompt?.append ?? null;
      result = { sessionId };
      break;
    case 'session/prompt': {
      const [block] = params.prompt;
      assert.equal(params.prompt.length, 1);
      const text = `message=${block.text} context=${appended ? appended.includes('set a goal with /goal') : 'none'}`;
      put({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
      result = { stopReason: 'end_turn' };
      break;
    }
    default:
      break;
  }
  if (id != null) put({ id, result });
});
