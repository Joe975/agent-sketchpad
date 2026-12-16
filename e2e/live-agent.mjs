// Manual smoke test against a REAL agent CLI (costs a little quota; not part of npm test).
//   node e2e/live-agent.mjs claude [model]
//   node e2e/live-agent.mjs codex
// Sends a sketch, auto-approves permission prompts, and prints what came back.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/app.js';
import { loadConfig, ROOT } from '../server/config.js';

const agent = process.argv[2] ?? 'claude';
const model = process.argv[3] ?? null;
const sketch = path.join(ROOT, 'e2e', 'artifacts', 'reply.png');
if (!fs.existsSync(sketch)) throw new Error('run npm run test:e2e first (it makes the sample sketch)');

const config = loadConfig({
  file: null,
  overrides: {
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sp-live-')),
    projectRoots: [],
    agents: { claude: { enabled: agent === 'claude', model }, codex: { enabled: agent === 'codex', model }, echo: { enabled: false } },
  },
});
const ctx = createServer({ config });
await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));

const approvals = [];
ctx.approvals.on('request', (a) => {
  approvals.push(`${a.toolName}: ${a.detail}`);
  console.log(`  [approval asked] ${a.toolName}: ${a.detail} -> allow`);
  ctx.approvals.resolve(a.id, true);
});
ctx.runs.on('event', ({ event }) => {
  if (event.type === 'tool') console.log(`  [tool] ${event.name}: ${event.detail}`);
  if (event.type === 'error') console.log(`  [error] ${event.message}`);
});

const session = ctx.store.createSession({ projectId: 'scratch', agent });
const text =
  'In one sentence, describe the shape in the sketch. Then run this exact shell command: node -e "console.log(6*7)" ' +
  'and report its output. Finally copy the sketch file into the folder for images to show me.';
const t0 = Date.now();
ctx.runs.submit(session.id, { text, imageBuffer: fs.readFileSync(sketch) });
await ctx.runs.idle(session.id);

const s = ctx.store.getSession(session.id);
const turn = s.turns.at(-1);
console.log(`\nstatus: ${turn.status} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`reply: ${turn.text}`);
console.log(`images back: ${turn.images.length}`);
console.log(`approvals asked: ${approvals.length}`);
console.log(`agent session: ${JSON.stringify(s.agentSessions)}`);

// Revision: should resume the same agent conversation.
ctx.runs.submit(session.id, { text: 'What number did the command print? Answer with just the number.' });
await ctx.runs.idle(session.id);
const s2 = ctx.store.getSession(session.id);
console.log(`revision reply: ${s2.turns.at(-1).text} (status ${s2.turns.at(-1).status})`);
console.log(`same agent session: ${JSON.stringify(s2.agentSessions) === JSON.stringify(s.agentSessions)}`);
ctx.server.close();
process.exit(0);
