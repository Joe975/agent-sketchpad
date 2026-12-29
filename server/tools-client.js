import { serveMcp } from './mcp-stdio.js';

/**
 * Stdio MCP server whose tools run in the sketchpad server, which knows the run by its secret.
 * Env: SKETCHPAD_CHATS_URL, SKETCHPAD_CHATS_SECRET
 */
export function serveRemoteTools({ name, tools }) {
  async function call(tool, args) {
    try {
      const res = await fetch(process.env.SKETCHPAD_CHATS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: process.env.SKETCHPAD_CHATS_SECRET, tool, args }),
      });
      const body = await res.json();
      return res.ok ? { text: body.text } : { text: body.error ?? `HTTP ${res.status}`, isError: true };
    } catch (err) {
      return { text: `Sketchpad unreachable: ${err.message}`, isError: true };
    }
  }
  serveMcp({ name, tools, call });
}
