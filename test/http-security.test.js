import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createServer, sameOriginSocket } from '../server/app.js';
import { loadConfig } from '../server/config.js';

test('plain HTTP mode sends the security headers and refuses sockets opened by other origins', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-http-'));
  const config = loadConfig({ file: null, overrides: { dataDir, projectRoots: [],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } } } });
  const ctx = createServer({ config, webDist: path.join(dataDir, 'no-web') });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => ctx.server.close(resolve)));
  const host = `127.0.0.1:${ctx.server.address().port}`;

  const res = await fetch(`http://${host}/api/health`);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /img-src 'self' data: blob:;/);
  // The canvas fetches captured views and pasted images from data: and blob: URLs.
  assert.match(csp, new RegExp(`connect-src 'self' data: blob: ws://${host.replace(/\./g, '\\.')};`));
  assert.equal(res.headers.get('cache-control'), 'no-store');

  const cookie = `sp_auth=${ctx.auth.token}`;
  const open = (origin) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://${host}/ws`, { headers: { cookie }, origin });
    ws.on('message', () => { ws.close(); resolve('open'); });
    ws.on('error', () => resolve('refused'));
  });
  assert.equal(await open(`http://${host}`), 'open');
  assert.equal(await open('http://127.0.0.1:9999'), 'refused', 'another local web server shares the cookie');
});

test('socket origin must match the host it connects to', () => {
  const req = (origin, host) => ({ headers: { origin, host } });
  assert.equal(sameOriginSocket(req('http://192.168.1.50:8830', '192.168.1.50:8830')), true);
  assert.equal(sameOriginSocket(req('http://192.168.1.50:3000', '192.168.1.50:8830')), false);
  assert.equal(sameOriginSocket(req('not a url', '192.168.1.50:8830')), false);
  assert.equal(sameOriginSocket(req(undefined, '192.168.1.50:8830')), true);
});
