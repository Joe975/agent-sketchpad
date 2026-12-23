import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../server/config.js';
import { openLeases } from '../server/leases.js';

const ledger = openLeases(loadConfig({ file: process.env.SKETCHPAD_LEASE_CONFIG }));
const print = value => console.log(JSON.stringify(value));

async function managed(lease, [command, ...args]) {
  let timer;
  try {
    if (!command) throw Error('Expected an executable and optional arguments');
    const child = spawn(command, args, { stdio: 'inherit', windowsHide: true });
    function stop() {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      if (process.platform === 'win32') {
        const result = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        if (result.status === 0) return;
      }
      child.kill('SIGTERM');
    }
    timer = setInterval(() => {
      try {
        if (!ledger.heartbeat(lease.token).stop) return;
      } catch (error) { console.error(error.message); }
      stop();
    }, 2000);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    });
  } finally {
    clearInterval(timer);
    ledger.release(lease.token);
  }
}

// Stdio agents can only coordinate. No process launch or PC controls over MCP.
const specs = {
  status: ['List resources, leases and the current PC claim', []],
  acquire: ['Reserve one resource. If busy, wait and retry.', ['resource', 'owner', 'task']],
  heartbeat: ['Renew a lease. Stop immediately on stop=true.', ['token']],
  release: ['Return a lease when work ends', ['token']],
};
const tools = Object.entries(specs).map(([name, [description, required]]) => ({
  name, description, inputSchema: { type: 'object', required, additionalProperties: false,
    properties: Object.fromEntries(required.map(key => [key, { type: 'string' }])) },
}));
async function serve() {
  for await (const line of createInterface({ input: process.stdin })) {
    let id = null;
    try {
      const message = JSON.parse(line);
      if (message.id === undefined) continue;
      id = message.id;
      const { method, params } = message;
      let result;
      if (method === 'initialize') result = {
        protocolVersion: '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'sketchpad-leases', version: '1.0.0' },
      };
      else if (method === 'ping') result = {};
      else if (method === 'tools/list') result = { tools };
      else if (method === 'tools/call' && Object.hasOwn(specs, params.name)) {
        try {
          const args = specs[params.name][1].map(key => params.arguments?.[key]);
          if (args.some(arg => typeof arg !== 'string')) throw Error('Missing string argument');
          const value = ledger[params.name](...args);
          result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
        } catch (error) {
          result = { isError: true, content: [{ type: 'text', text: error.message }] };
        }
      } else {
        print({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method or tool' } });
        continue;
      }
      print({ jsonrpc: '2.0', id, result });
    } catch (error) {
      print({ jsonrpc: '2.0', id, error: { code: -32600, message: error.message } });
    }
  }
}

try {
  const [action, ...args] = process.argv.slice(2);
  if (action === 'mcp') await serve();
  else if (action === 'status') print(ledger.status());
  else if (action === 'release' || action === 'heartbeat') print(ledger[action](args[0]));
  else if (action === 'acquire' || action === 'run') {
    const [resource, owner, task, ...rest] = args;
    const wait = rest[0] === '--wait' ? Number(rest.splice(0, 2)[1]) : 0;
    if (!Number.isSafeInteger(wait) || wait < 0) throw Error('Expected wait in seconds');
    const deadline = Date.now() + wait * 1000;
    let lease;
    while ((lease = ledger.acquire(resource, owner, task)).busy && Date.now() < deadline) {
      await sleep(Math.min(1000, deadline - Date.now()));
    }
    if (lease.busy) process.exitCode = 2;
    if (lease.busy || action === 'acquire') print(lease);
    else await managed(lease, rest);
  } else throw Error('Use status, acquire, heartbeat, release, run or mcp');
} finally { ledger.close(); }
