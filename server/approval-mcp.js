#!/usr/bin/env node
// Minimal stdio MCP server that Claude Code calls as its --permission-prompt-tool.
// It forwards each permission request to the sketchpad server, which asks the tablet
// and holds the request open until the user taps Allow or Deny.
//
// Env: SKETCHPAD_APPROVAL_URL, SKETCHPAD_APPROVAL_SECRET
import { serveMcp } from './mcp-stdio.js';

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

serveMcp({
  name: 'sketchpad-approval',
  tools: [TOOL],
  call: async (_name, args) => ({ text: JSON.stringify(await decide(args)) }),
});
