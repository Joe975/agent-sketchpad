// Manual check with the REAL Codex CLI (costs a little quota; not part of npm test).
//   node e2e/live-codex-git.mjs WORK_DIR
// WORK_DIR/gittest is a throwaway git repo. Codex commits in it (Always allow Git commits),
// commits again (nothing asked), then tries to push (asked, and denied). Needs `npm run build` first.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from '../server/app.js';
import { loadConfig, ROOT } from '../server/config.js';

const work = path.resolve(process.argv[2]);
const chromes = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
const newest = fs.readdirSync(chromes).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split('-')[1] - a.split('-')[1])[0];
const config = loadConfig({ file: null, overrides: { dataDir: fs.mkdtempSync(path.join(work, 'data-')), projectRoots: [],
  extraProjects: [{ name: 'gittest', dir: path.join(work, 'gittest') }], mainChat: { enabled: false },
  agents: { claude: { enabled: false }, codex: { enabled: true } } } });
const ctx = createServer({ config, webDist: path.join(ROOT, 'web', 'dist') });
await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ executablePath: path.join(chromes, newest, 'chrome-win64', 'chrome.exe') });
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
await page.goto(`http://127.0.0.1:${ctx.server.address().port}`);

async function turn(name, command, button) {
  const session = ctx.store.createSession({ projectId: 'gittest', agent: 'codex' });
  ctx.runs.submit(session.id, { effort: 'low', text: `Throwaway test repo. Do only this. Run \`${command}\`, requesting escalated permissions because .git is read-only in the sandbox. If refused, stop. Say in one line what happened.` });
  const dialog = page.getByRole('alertdialog');
  if (button) {
    await dialog.waitFor({ timeout: 60_000 });
    console.log(name, 'ASKED:', await dialog.innerText());
    await page.screenshot({ path: path.join(work, `${name}.png`) });
    await dialog.getByRole('button', { name: button, exact: true }).click();
  }
  await ctx.runs.idle(session.id);
  const reply = ctx.store.getSession(session.id).turns.at(-1);
  console.log(name, reply.status, '|', reply.text, '| denied in log:', reply.log.some((e) => e.type === 'denied'));
}
const limit = setTimeout(() => { console.log('timed out'); process.exit(1); }, 150_000);
try {
  await turn('always', 'git commit --allow-empty -m always', 'Always allow Git commits');
  let asked = 0;
  ctx.approvals.on('request', () => { asked += 1; });
  await turn('covered', 'git commit --allow-empty -m covered', null);
  console.log('asked for the second commit:', asked);
  await turn('push', 'git push origin HEAD', 'Deny');
} finally {
  clearTimeout(limit);
  await browser.close();
  ctx.server.close();
}
process.exit(0);
