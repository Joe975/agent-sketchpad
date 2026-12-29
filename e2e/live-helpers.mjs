// Manual check of helper chats with REAL agents (costs quota; not part of npm test).
//   node e2e/live-helpers.mjs LEAD[:model] HELPER[:model] WORK_DIR
// Agents: claude, codex, antigravity. In a throwaway repo, the lead starts a helper with its own copy,
// is woken with the result and merges it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server/app.js';
import { loadConfig } from '../server/config.js';

const [[leadAgent, leadModel = ''], [helperAgent, helperModel = '']] = process.argv.slice(2, 4).map((a) => a.split(':'));
const work = fs.mkdtempSync(path.join(path.resolve(process.argv[4]), `${leadAgent}-`));
const repo = path.join(work, 'greeter');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
fs.mkdirSync(repo);
git('init', '-q', '-b', 'main');
fs.writeFileSync(path.join(repo, 'hello.txt'), 'hello\n');
git('add', '.');
git('commit', '-qm', 'first');

// The real settings are untracked, so a worktree has none of its own.
const mine = loadConfig(process.env.SKETCHPAD_CONFIG ? { file: process.env.SKETCHPAD_CONFIG } : {}).agents;
const config = loadConfig({ file: null, overrides: { dataDir: path.join(work, 'data'), projectRoots: [], mainChat: { enabled: false }, helperGatherMs: 1000,
  extraProjects: [{ name: 'greeter', dir: repo }], agents: mine } });
const ctx = createServer({ config });
await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
const t0 = Date.now();
const log = (...line) => console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s [${leadAgent}]`, ...line);
const lead = ctx.store.createSession({ title: 'Lead', projectId: 'greeter', agent: leadAgent });
const name = (id) => (id === lead.id ? 'lead' : 'helper');
let asked = 0;
ctx.approvals.on('request', (a) => {
  asked += 1;
  log(`ASKED (${name(a.sessionId)}), allowed:`, a.toolName, a.detail.slice(0, 200).replaceAll('\n', ' '));
  ctx.approvals.resolve(a.id, true);
});
ctx.runs.on('event', ({ sessionId, event }) => { if (['tool', 'denied', 'error'].includes(event.type)) log(name(sessionId), event.type, event.name ?? '', String(event.detail ?? event.message).slice(0, 160)); });
const limit = setTimeout(() => { log('TIMED OUT'); process.exit(1); }, 280_000);

ctx.runs.submit(lead.id, { model: leadModel, text: `This is a throwaway test repo. Delegate this to one helper on ${helperAgent}${helperModel ? ` with model ${helperModel}` : ''}, with its own copy: add a line "goodbye" to hello.txt. When it finishes, merge its work into main here, then remove its worktree. Do not do the edit yourself. No tests or docs are needed.` });
while (!ctx.helpers.of(lead.id).length || ctx.helpers.outstanding(lead.id) || ctx.runs.isRunning(lead.id)) {
  if (!ctx.runs.isRunning(lead.id) && !ctx.helpers.of(lead.id).length) break;
  await new Promise((r) => setTimeout(r, 200));
}
clearTimeout(limit);
const { turns } = ctx.store.getSession(lead.id);
for (const t of turns) log(t.role, t.helperReport ? '(results)' : '', t.status ?? '', '|', t.text.replaceAll('\n', ' ').slice(0, 400));
for (const h of ctx.helpers.of(lead.id)) log('HELPER', h.agent, h.turns.at(-1).model, h.turns.at(-1).status, '|', h.turns.at(-1).text.replaceAll('\n', ' ').slice(0, 300));
log('main has:', JSON.stringify(git('show', 'main:hello.txt')), '| status:', JSON.stringify(git('status', '--short')), '| worktrees:', git('worktree', 'list').split('\n').length, '| questions asked:', asked);
ctx.shutdown(() => process.exit(0));
