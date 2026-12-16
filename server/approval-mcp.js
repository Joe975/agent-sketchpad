#!/usr/bin/env node
// Minimal stdio MCP server that Claude Code calls as its --permission-prompt-tool.
// It forwards each permission request to the sketchpad server, which asks the tablet
// and holds the request open until the user taps Allow or Deny.
//
// Env: SKETCHPAD_APPROVAL_URL, SKETCHPAD_APPROVAL_SECRET
import readline from 'node:readline';

const URL_ = process.env.SKETCHPAD_APPROVAL_URL;
const SECRET = process.env.SKETCHPAD_APPROVAL_SECRET;

const TOOL = {
  name: 'approve',
  description: 'Ask the user on their tablet whether a tool call may run.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      input: { type: 'object' },
      tool_use_id: { type: 'string' },
    },
    required: ['tool_name', 'input'],
  },
};

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
}

async function decide({ tool_name, input }, { url = URL_, secret = SECRET } = {}) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret, tool_name, input }),
    });
    if (!res.ok) return { behavior: 'deny', message: `Sketchpad approval failed: HTTP ${res.status}` };
    return await res.json();
  } catch (err) {
    return { behavior: 'deny', message: `Sketchpad unreachable: ${err.message}` };
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'sketchpad-approval', version: '0.1.0' },
        },
      });
    case 'ping':
      return send({ id, result: {} });
    case 'tools/list':
      return send({ id, result: { tools: [TOOL] } });
    case 'tools/call': {
      if (params?.name !== TOOL.name) return send({ id, error: { code: -32602, message: `unknown tool ${params?.name}` } });
      const decision = await decide(params.arguments ?? {});
      return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(decision) }] } });
    }
    default:
      return send({ id, error: { code: -32601, message: `method not found: ${method}` } });
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  handle(msg).catch((err) => {
    if (msg.id !== undefined) send({ id: msg.id, error: { code: -32603, message: err.message } });
  });
});
