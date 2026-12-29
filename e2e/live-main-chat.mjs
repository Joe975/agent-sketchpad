// Manual check of the main chat with REAL Claude (costs quota; not part of npm test).
//   node e2e/live-main-chat.mjs [model] ["a message to send after the plan"]
// Copies the real chats' session.json files to a temp folder, so the live chats are only read.
// Chats the main chat starts there run on the echo agent, so nothing touches a project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createClaudeAdapter } from '../server/agents/claude.js';
import { createEchoAdapter } from '../server/agents/echo.js';

const [model = 'sonnet', message = null] = process.argv.slice(2);
const source = process.env.SKETCHPAD_DATA ?? loadConfig().dataDir;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-live-main-'));
for (const id of fs.readdirSync(path.join(source, 'sessions'))) {
  const from = path.join(source, 'sessions', id, 'session.json');
  if (!fs.existsSync(from)) continue;
  const session = JSON.parse(fs.readFileSync(from, 'utf8'));
  delete session.checkIn; // never fire a real chat's bookings from the copy
  delete session.continuation;
  delete session.queue;
  if (session.turns.at(-1)?.status === 'running') session.turns.splice(-2); // or it reads as cut off by a restart
  fs.mkdirSync(path.join(dataDir, 'sessions', id), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'sessions', id, 'session.json'), JSON.stringify(session));
}
const real = createClaudeAdapter({ model });
const echo = createEchoAdapter();
const adapter = { ...real, start: (input) => (input.mainChat ? real : echo).start(input) };
const config = loadConfig({ file: null, overrides: { dataDir, mainChat: { planTime: null } } });
const ctx = createServer({ config, adapters: { claude: { label: 'Claude Code', adapter }, codex: { label: 'Codex', adapter: echo } } });
await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
ctx.approvals.on('request', (a) => {
  console.log(`  [approval asked, denied] ${a.toolName}: ${a.detail}`);
  ctx.approvals.resolve(a.id, false);
});
ctx.runs.on('event', ({ sessionId, event }) => {
  if (event.type === 'tool' || event.type === 'error') console.log(`  [${sessionId === ctx.mainChat.state.sessionId ? 'main' : sessionId}] ${event.name ?? ''} ${event.detail ?? event.message}`);
});

async function show(label, start) {
  const t0 = Date.now();
  start();
  const { id } = ctx.mainChat.open();
  await ctx.runs.idle(id);
  const turn = ctx.runs.load(id).turns.at(-1);
  console.log(`\n== ${label}: ${turn.status} in ${Math.round((Date.now() - t0) / 1000)} s, ${turn.context?.used} tokens of context, $${turn.log.find((e) => e.type === 'result')?.costUsd?.toFixed(2)}\n${turn.text}`);
  console.log('suggestions:', JSON.stringify(turn.suggestions, null, 1));
  console.log('chats:', JSON.stringify(turn.chats));
}
await show('plan', () => ctx.mainChat.plan());
if (message) await show('message', () => ctx.runs.submit(ctx.mainChat.open().id, { text: message, model }));
console.log('notes:', ctx.mainChat.state.notes);
ctx.server.close();
fs.rmSync(dataDir, { recursive: true, force: true });
process.exit(0);
