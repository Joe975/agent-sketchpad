#!/usr/bin/env node
// Minimal stdio MCP server that Claude Code calls as its --permission-prompt-tool.
// It forwards each permission request to the sketchpad server, which asks the tablet
// and holds the request open until the user taps Allow or Deny.
//
// Env: SKETCHPAD_APPROVAL_URL, SKETCHPAD_APPROVAL_SECRET
import http from 'node:http';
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

/** POST and wait as long as the server holds the request. fetch() gives up after five minutes without a reply. */
function post(url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function decide({ tool_name, input }, { url = URL_, secret = SECRET } = {}) {
  try {
    const { status, text } = await post(url, { secret, tool_name, input });
    if (status !== 200) return { behavior: 'deny', message: `Sketchpad approval failed: HTTP ${status}` };
    return JSON.parse(text);
  } catch (err) {
    return { behavior: 'deny', message: `Sketchpad unreachable: ${err.message}` };
  }
}

serveMcp({
  name: 'sketchpad-approval',
  tools: [TOOL],
  call: async (_name, args) => ({ text: JSON.stringify(await decide(args)) }),
});
