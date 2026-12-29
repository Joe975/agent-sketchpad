import readline from 'node:readline';

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
}

/** A minimal stdio MCP server. `call(name, args)` returns { text, isError? } for a listed tool. */
export function serveMcp({ name, tools, call }) {
  async function handle({ id, method, params }) {
    if (id === undefined) return; // notification
    switch (method) {
      case 'initialize':
        return send({
          id,
          result: {
            protocolVersion: params?.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name, version: '0.1.0' },
          },
        });
      case 'ping':
        return send({ id, result: {} });
      case 'tools/list':
        return send({ id, result: { tools } });
      case 'tools/call': {
        if (!tools.some((tool) => tool.name === params?.name)) return send({ id, error: { code: -32602, message: `unknown tool ${params?.name}` } });
        const { text, isError = false } = await call(params.name, params.arguments ?? {});
        return send({ id, result: { content: [{ type: 'text', text }], ...(isError && { isError }) } });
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
}
