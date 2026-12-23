// End-to-end: real browser at 10-inch tablet size against the real server with the echo agent.
// Needs `npm run build` first. Uses an installed Chromium if Playwright's own isn't downloaded.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from '../server/app.js';
import { loadConfig, ROOT } from '../server/config.js';
import { createEchoAdapter } from '../server/agents/echo.js';
import { openLeases } from '../server/leases.js';
import { tabletFixture } from '../test/helpers/tablet-fixture.js';

const ARTIFACTS = path.join(ROOT, 'e2e', 'artifacts');
const WEB_DIST = process.env.SKETCHPAD_TEST_WEB_DIST ?? path.join(ROOT, 'web', 'dist');
let ctx, base, browser;

function findChromium() {
  if (process.env.SKETCHPAD_CHROMIUM) return process.env.SKETCHPAD_CHROMIUM;
  const dir = path.join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  if (!fs.existsSync(dir)) return undefined;
  const builds = fs.readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split('-')[1] - a.split('-')[1]);
  for (const b of builds) {
    const exe = path.join(dir, b, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

before(async () => {
  assert.ok(fs.existsSync(path.join(WEB_DIST, 'index.html')), 'run `npm run build` first');
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const parts = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-model-project-'));
  const config = loadConfig({
    file: null,
    overrides: {
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sp-e2e-')),
      projectRoots: [],
      extraProjects: [{ name: 'parts', dir: parts }],
      agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true, delayMs: 200 } },
    },
  });
  const adapter = createEchoAdapter({ delayMs: 200 });
  const start = adapter.start;
  adapter.start = (input) => {
    if (input.text === 'Fix the anchor') fs.copyFileSync(path.join(ROOT, 'examples/phone-stand/base.stl'), path.join(input.outboxDir, 'revised.stl'));
    return start(input);
  };
  // These contexts simulate remote tablets, which still need pairing.
  ctx = createServer({ config, webDist: WEB_DIST, adapters: { echo: { label: 'Echo (test)', adapter } }, localBrowser: () => false });
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
  try {
    browser = await chromium.launch();
  } catch {
    browser = await chromium.launch({ executablePath: findChromium() });
  }
});

after(async () => {
  await browser?.close();
  await new Promise((r) => ctx.server.close(r));
});

const TABLET = { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: false };

async function assertReplyFitsViewport(page, { inline = false } = {}) {
  await page.waitForFunction(() => {
    const composer = document.querySelector('.reply-form')?.getBoundingClientRect();
    const viewport = window.visualViewport;
    return composer && Math.abs(viewport.pageTop - window.scrollY + viewport.height - composer.bottom) <= 1;
  }, null, { timeout: 3000 });
  const layout = await page.locator('.reply-form').evaluate((form) => {
    const composer = form.getBoundingClientRect();
    const input = form.querySelector('textarea').getBoundingClientRect();
    // Every visible button shares one row: below a full-width message, or beside it on short screens.
    const buttons = [...form.querySelectorAll(':scope > button, :scope > details > summary')]
      .map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0);
    return {
      inputTopPadding: input.top - composer.top,
      buttonsBottomPadding: composer.bottom - Math.max(...buttons.map((b) => b.bottom)),
      oneRow: buttons.every((b) => b.top === buttons[0].top),
      below: buttons[0].top >= input.bottom,
      inline: buttons[0].top === input.top && buttons.length === 2,
      inputWidth: input.width,
      fullWidth: input.width >= composer.width - 30,
    };
  });
  assert.ok(layout.inputTopPadding >= 12 && layout.buttonsBottomPadding >= 12, JSON.stringify(layout));
  assert.ok(layout.oneRow && (inline ? layout.inline && layout.inputWidth >= 150 : layout.below && layout.fullWidth), JSON.stringify(layout));
}

test('the hardware widget shows live percentages and expands for history, VRAM, temperature and power', async (t) => {
  let fresh = true;
  const secure = await tabletFixture(t, {
    webDist: WEB_DIST,
    hardwareStatus: async () => ({
      latest: { at: Date.now(), cpu: 13, ram: 66, gpu: 0, vram: 84, power: 42, temperature: 36 },
      history: Array.from({ length: 60 }, (_, index) => ({
        cpu: (index * 13) % 38, ram: 60 + (index % 13), gpu: index % 12 === 0 ? null : (index * 17) % 80,
      })),
      disks: [
        { drive: 'C:', total: 2_047_000_000_000, free: 190_000_000_000, used: 90.7 },
        { drive: 'G:', total: 2_000_000_000_000, free: 1_008_000_000_000, used: 49.6 },
      ],
      available: fresh,
      fresh,
    }),
  });
  const context = await browser.newContext({
    ...TABLET, ignoreHTTPSErrors: true,
    clientCertificates: [{ origin: secure.origin, certPath: secure.file('tablet.pem'), keyPath: secure.file('tablet.key') }],
  });
  try {
    const page = await context.newPage();
    await page.goto(secure.origin);
    const summary = page.locator('[data-kind=hardware] .usage-summary');
    const panel = page.getByRole('region', { name: 'Test PC hardware' });
    await summary.getByText('13%').waitFor();
    assert.equal(await summary.getByText('66%').count(), 1);
    assert.equal(await summary.getByText('0%', { exact: true }).count(), 1);
    assert.equal(await panel.count(), 0);
    await summary.tap();
    await panel.getByText('84%').waitFor();
    assert.equal(await panel.getByText('36 °C').count(), 1);
    assert.equal(await panel.getByText('42 W').count(), 1);
    assert.equal(await panel.locator('.hardware-metric[data-metric=cpu] .hardware-history span').count(), 60);
    await panel.getByText('190 GB free of 2.0 TB').waitFor();
    assert.equal(await panel.getByRole('meter', { name: 'G: used' }).getAttribute('aria-valuenow'), '50');
    assert.equal(await page.locator('[data-kind=hardware] .usage-summary').getByText('C:').count(), 0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'hardware-tablet.png') });
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 390, height: 844 });
    await summary.tap();
    const bounds = await panel.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
    await page.screenshot({ path: path.join(ARTIFACTS, 'hardware-phone.png') });
    fresh = false;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await panel.getByText('Hardware monitor unavailable.').waitFor();
    assert.equal(await summary.getByText('—', { exact: true }).count(), 3);
    await panel.getByRole('button', { name: 'Close' }).tap();
    await panel.waitFor({ state: 'hidden' });
  } finally {
    await context.close();
  }
});

test('claim PC interrupts a managed resource and leaves protected work alone', async (t) => {
  const leases = { gpu: true, checkout: false };
  const secure = await tabletFixture(t, { webDist: WEB_DIST, leases });
  const ledger = openLeases({ dataDir: secure.file('data'), leases });

  const job = ledger.acquire('gpu', 'agent', 'Render');
  ledger.acquire('checkout', 'editor', 'Editing');
  const context = await browser.newContext({
    ...TABLET, ignoreHTTPSErrors: true,
    clientCertificates: [{ origin: secure.origin, certPath: secure.file('tablet.pem'), keyPath: secure.file('tablet.key') }],
  });
  try {
    const page = await context.newPage();
    await page.goto(secure.origin);
    await page.locator('[data-kind=leases] summary').tap();
    const panel = page.getByRole('region', { name: 'Workspace leases' });
    const tap = name => panel.getByRole('button', { name, exact: true }).tap();
    await tap('Claim PC');
    await panel.locator('.claim-pc').getByText(/Render/).waitFor();
    assert.equal(await panel.locator('.claim-pc').getByText(/Editing/).count(), 0);
    await tap('Claim now');
    await panel.getByText('Lease revoked').waitFor();
    assert.equal(ledger.heartbeat(job.token).stop, true);
    assert.equal(ledger.status().leases[0].resource, 'checkout');
    await page.screenshot({ path: path.join(ARTIFACTS, 'claim.png') });
    await tap('Release');
    await panel.getByText('Claim PC', { exact: true }).waitFor();
    assert.equal(ledger.status().claim, null);
  } finally {
    ledger.close();
    await context.close();
  }
});

test('subscription readout sits with hardware and expands for usage windows and reset times', async (t) => {
  const observedAt = new Date().toISOString();
  const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const quota = (usedPct, stale = false, scope = null) => ({ window: 'weekly', scope, usedPct, resetsAt, stale });
  let sharedCapped = false;
  const secure = await tabletFixture(t, {
    webDist: WEB_DIST,
    hardwareStatus: async () => ({
      latest: { at: Date.now(), cpu: 13, ram: 66, gpu: 0 }, history: [], available: true, fresh: true,
    }),
    subscriptionUsage: Object.assign(async ({ refresh = false } = {}) => [
      { id: 'claude', observedAt, windows: [
        quota(100, false, 'Fable'), quota(100, true, 'Opus'), quota(refresh ? 42 : 73),
        { ...quota(sharedCapped ? 100 : 12), window: '5h' },
      ] },
      { id: 'codex', observedAt, windows: [quota(64)] },
      { id: 'antigravity', observedAt, windows: [quota(0, false, 'Gemini Flash')] },
    ], { canRefresh: true }),
  });
  const context = await browser.newContext({
    ...TABLET, ignoreHTTPSErrors: true,
    clientCertificates: [{ origin: secure.origin, certPath: secure.file('tablet.pem'), keyPath: secure.file('tablet.key') }],
  });
  try {
    const page = await context.newPage();
    await page.goto(secure.origin);
    const hardware = page.locator('[data-kind=hardware] .usage-summary');
    const summary = page.locator('[data-kind=subscription] .usage-summary');
    const fableCap = summary.getByText('Fable capped', { exact: true });
    const panel = page.getByRole('region', { name: 'AI subscription usage' });
    await summary.getByText('73%', { exact: true }).waitFor();
    await fableCap.waitFor();
    assert.ok(await fableCap.evaluate((label) => label.scrollWidth <= label.clientWidth));
    assert.equal(await summary.getByText('100%', { exact: true }).count(), 0);
    assert.equal(await summary.getByText(/Opus|models capped/).count(), 0);
    assert.equal(await summary.getByText('64%').count(), 1);
    assert.equal(await summary.getByText('0%', { exact: true }).count(), 1);
    assert.equal(await panel.count(), 0);
    await summary.screenshot({ path: path.join(ARTIFACTS, 'subscription-capped-header.png'), scale: 'css' });
    await hardware.tap();
    const hardwarePanel = page.getByRole('region', { name: 'Test PC hardware' });
    await hardwarePanel.waitFor();
    await summary.tap();
    await hardwarePanel.waitFor({ state: 'hidden' });
    await panel.getByText('Fable (Weekly)').waitFor();
    assert.equal(await panel.getByText('Stale reading').count(), 1);
    assert.equal(await panel.getByText(/^Resets /).count(), 6);
    assert.equal(await panel.getByText('Gemini Flash (Weekly)').count(), 1);
    await page.screenshot({ path: path.join(ARTIFACTS, 'subscription-tablet.png') });
    await panel.getByRole('button', { name: 'Update' }).tap();
    await panel.getByText('42% used').waitFor();
    await summary.getByText('42%').waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'subscription-updated.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    const bounds = await panel.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.ok(await fableCap.evaluate((label) => label.scrollWidth <= label.clientWidth));
    await page.screenshot({ path: path.join(ARTIFACTS, 'subscription-phone.png') });
    sharedCapped = true;
    await panel.getByRole('button', { name: 'Update' }).tap();
    await summary.getByText('Capped', { exact: true }).waitFor();
    assert.equal(await fableCap.count(), 0);
    await panel.getByRole('button', { name: 'Close' }).tap();
    await panel.waitFor({ state: 'hidden' });
  } finally {
    await context.close();
  }
});

test('certificate-paired tablet restores projects and conversations through URL navigation', async (t) => {
  const secure = await tabletFixture(t, { webDist: WEB_DIST });
  const context = await browser.newContext({
    ...TABLET,
    ignoreHTTPSErrors: true, // The fixture uses its own temporary test CA.
    clientCertificates: [{ origin: secure.origin, certPath: secure.file('tablet.pem'), keyPath: secure.file('tablet.key') }],
  });
  try {
    const page = await context.newPage();
    await page.goto(secure.origin);
    await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
    await page.locator('.dot.online').waitFor();
    assert.equal(new URL(page.url()).search, '?view=projects');
    await page.getByRole('searchbox', { name: 'Find a project' }).fill('demo');
    await page.getByRole('button', { name: 'demo', exact: true }).click();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    assert.equal(new URL(page.url()).search, '?view=projects&project=demo');
    await page.reload();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    await page.getByRole('button', { name: 'TODO.md' }).click();
    await page.getByText('Review the prototype').waitFor();
    await page.getByText('Record the bench test').waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'projects-tablet.png') });
    await page.getByLabel('What should the agent do in demo?').fill('Update the prototype notes');
    await page.getByLabel('What should the agent do in demo?').evaluate((box) => {
      const data = new DataTransfer();
      data.items.add(new File(['fake png'], 'image.png', { type: 'image/png' }));
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.locator('.project-update .attach-chip', { hasText: /^pasted-\d+\.png/ }).waitFor();
    const model = page.getByRole('combobox', { name: 'Model', exact: true });
    const effort = page.getByRole('combobox', { name: 'Effort', exact: true });
    await model.selectOption('echo-small');
    await effort.selectOption('high');
    await effort.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACTS, 'project-agent-options.png') });
    await page.getByRole('button', { name: 'Start update' }).click();
    await page.getByText('Echo: Update the prototype notes {echo-small high}', { exact: true }).waitFor();
    const reply = page.getByLabel('Follow-up message');
    const replyButton = page.getByRole('button', { name: 'Reply', exact: true });
    const session = secure.store.listSessions().find((s) => s.title === 'Update the prototype notes');
    assert.match(secure.store.getSession(session.id).turns[0].files[0].name, /^pasted-\d+\.png$/);
    const threadUrl = page.url();
    assert.deepEqual(Object.fromEntries(new URL(threadUrl).searchParams), {
      view: 'sketch', project: 'demo', session: session.id, replies: '1',
    });
    const agentSessions = secure.store.getSession(session.id).agentSessions;
    const sessionCount = secure.store.listSessions().length;
    assert.equal(await replyButton.isDisabled(), true);
    await reply.fill('Add the measurements');
    await page.screenshot({ path: path.join(ARTIFACTS, 'conversation-tablet.png') });
    // Simulate a keyboard that shrinks and pans only the visual viewport.
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      Object.defineProperty(viewport, 'height', { configurable: true, value: 432 });
      viewport.dispatchEvent(new Event('resize'));
      Object.defineProperty(viewport, 'pageTop', { configurable: true, value: 96 });
      viewport.dispatchEvent(new Event('scroll'));
    });
    assert.equal(await page.evaluate(() => innerHeight), TABLET.viewport.height);
    await assertReplyFitsViewport(page);
    await replyButton.click();
    await page.getByText('Echo: Add the measurements [resumed] {echo-small high}', { exact: true }).waitFor();
    assert.equal(await reply.inputValue(), '');

    await page.reload();
    await page.getByText('Echo: Add the measurements [resumed] {echo-small high}', { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    const replyOptions = page.getByLabel('Model and effort', { exact: true });
    await replyOptions.click();
    assert.equal(await model.inputValue(), 'echo-small');
    assert.equal(await effort.inputValue(), 'high');
    await model.selectOption('');
    await effort.selectOption('low');
    await page.screenshot({ path: path.join(ARTIFACTS, 'reply-agent-options-phone.png') });
    await replyOptions.click();
    await reply.fill('Include the bench result');
    await page.screenshot({ path: path.join(ARTIFACTS, 'conversation-phone.png') });
    // Also exercise a browser that resizes the whole layout when the keyboard opens.
    await page.setViewportSize({ width: 390, height: 360 });
    await assertReplyFitsViewport(page, { inline: true });
    await page.screenshot({ path: path.join(ARTIFACTS, 'conversation-keyboard.png') });
    const threadHeight = (await page.locator('.panel .thread').boundingBox()).height;
    assert.ok(threadHeight >= 100, `thread is ${threadHeight}px`);
    await replyButton.click();
    await page.getByText('Echo: Include the bench result [resumed] {low}', { exact: true }).waitFor();
    assert.equal(secure.store.listSessions().length, sessionCount);
    const saved = secure.store.getSession(session.id);
    assert.deepEqual(saved.agentSessions, agentSessions);
    assert.deepEqual(saved.turns.filter((turn) => turn.role === 'user').map((turn) => [turn.text, turn.images.length]), [
      ['Update the prototype notes', 0],
      ['Add the measurements', 0],
      ['Include the bench result', 0],
    ]);

    await page.setViewportSize({ width: 390, height: 844 });
    await assertReplyFitsViewport(page);
    await replyOptions.click();
    assert.equal(await model.inputValue(), '');
    assert.equal(await effort.inputValue(), 'low');
    await replyOptions.click();
    await page.goBack();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    assert.equal(new URL(page.url()).search, '?view=projects&project=demo');
    await page.goForward();
    await page.getByText('Echo: Include the bench result [resumed] {low}', { exact: true }).waitFor();
    assert.equal(page.url(), threadUrl);

    await page.getByRole('button', { name: 'Replies', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get('replies'), '0');
    await reply.waitFor({ state: 'hidden' });
    await page.goBack();
    await reply.waitFor();
    assert.equal(page.url(), threadUrl);

    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();

    await page.getByLabel('What should the agent do in demo?').fill('Review the bench notes');
    assert.equal(await model.inputValue(), 'echo-small');
    assert.equal(await effort.inputValue(), 'high');
    await model.selectOption('');
    await effort.selectOption('');
    await page.getByRole('button', { name: 'Start update' }).click();
    await page.getByText('Echo: Review the bench notes', { exact: true }).waitFor();
    const secondThreadUrl = page.url();
    assert.notEqual(new URL(secondThreadUrl).searchParams.get('session'), session.id);
    await page.goBack();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    await page.goBack();
    await page.getByText('Echo: Include the bench result [resumed] {low}', { exact: true }).waitFor();
    assert.equal(page.url(), threadUrl);
    await page.goForward();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    await page.goForward();
    await page.getByText('Echo: Review the bench notes', { exact: true }).waitFor();
    assert.equal(page.url(), secondThreadUrl);
    await page.goto(threadUrl);
    await page.getByText('Echo: Include the bench result [resumed] {low}', { exact: true }).waitFor();
    assert.equal(await page.getByText('Echo: Review the bench notes', { exact: true }).count(), 0);

    const missing = new URL(threadUrl);
    missing.searchParams.set('session', 'unavailable');
    await page.goto(missing.href);
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    assert.equal(new URL(page.url()).search, '?view=projects&project=demo');
    await page.getByRole('button', { name: 'All projects' }).click();
    assert.equal(new URL(page.url()).search, '?view=projects');
    await page.getByRole('button', { name: 'demo', exact: true }).click();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'projects-phone.png') });

    const activity = page.locator('.project-detail .project-activity').first();
    await page.getByRole('button', { name: 'Flag Update the prototype notes' }).click();
    await page.getByRole('heading', { name: 'Flagged', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Recent', exact: true }).waitFor();
    assert.equal(await activity.locator('li').count(), 1);
    assert.match(await activity.innerText(), /Update the prototype notes/);
    assert.equal(secure.store.getSession(session.id).flagged, true);
    await page.setViewportSize(TABLET.viewport);
    await page.getByRole('heading', { name: 'Flagged', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACTS, 'project-flagged.png') });
    await page.reload();
    await page.getByRole('button', { name: 'Unflag Update the prototype notes' }).click();
    await page.getByRole('heading', { name: 'Flagged', exact: true }).waitFor({ state: 'detached' });
    assert.equal(secure.store.getSession(session.id).flagged, undefined);

    const doomed = secure.store.listSessions().find((s) => s.title === 'Review the bench notes');
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: 'Delete Review the bench notes' }).click();
    assert.ok(secure.store.getSession(doomed.id));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Delete Review the bench notes' }).click();
    await page.getByRole('button', { name: 'Delete Review the bench notes' }).waitFor({ state: 'detached' });
    assert.equal(secure.store.listSessions().some((s) => s.id === doomed.id), false);

    // Repeat: the Run dropdown starts the first chat now and lists the repeat with Stop.
    await page.getByLabel('What should the agent do in demo?').fill('Keep porting the notes');
    await page.getByRole('combobox', { name: 'Run', exact: true }).selectOption('30');
    await page.getByLabel('Until', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Start repeating' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACTS, 'project-repeat-form.png') });
    await page.getByRole('button', { name: 'Start repeating' }).click();
    await page.getByText('Echo: Keep porting the notes', { exact: true }).waitFor();
    const firstRun = secure.store.listSessions().find((s) => s.title === 'Keep porting the notes (run 1)');
    assert.ok(firstRun, 'the first run is its own chat');
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    const repeating = page.getByRole('region', { name: 'Repeating instructions' });
    await repeating.getByText(/Every 30 min until .* 1 run/).waitFor();
    await repeating.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACTS, 'project-repeat-list.png') });
    await repeating.getByRole('button', { name: 'Stop' }).click();
    await repeating.getByText('Ended after 1 run: stopped').waitFor();
  } finally {
    await context.close();
  }
});

async function draw(page, points) {
  const box = await page.locator('.excalidraw canvas.interactive').boundingBox();
  const [first, ...rest] = points;
  await page.mouse.move(box.x + first[0], box.y + first[1]);
  await page.mouse.down();
  for (const [x, y] of rest) await page.mouse.move(box.x + x, box.y + y, { steps: 4 });
  await page.mouse.up();
}

test('pairing with the PIN keypad', async () => {
  const page = await browser.newPage(TABLET);
  await page.goto(base);
  await page.getByRole('heading', { name: 'Pair this tablet' }).waitFor();
  const pin = ctx.auth.newPin();
  for (const d of pin) await page.locator('.keypad button', { hasText: new RegExp(`^${d}$`) }).click();
  await page.locator('.topbar').waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'paired.png') });
  await page.close();
});

test('a new browser on this PC opens directly using its LAN address', async () => {
  const config = loadConfig({ file: null, overrides: {
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sp-local-browser-')), projectRoots: [],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } },
  } });
  const local = createServer({ config, webDist: WEB_DIST });
  await new Promise((resolve) => local.server.listen(0, '0.0.0.0', resolve));
  const ip = Object.values(os.networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && a.address.startsWith('192.168.'))?.address ?? '127.0.0.1';
  const context = await browser.newContext(TABLET);
  try {
    const page = await context.newPage();
    await page.goto(`http://${ip}:${local.server.address().port}`);
    await page.locator('.excalidraw canvas.interactive').waitFor();
    await page.locator('.dot.online').waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Pair this tablet' }).count(), 0);
    assert.ok((await context.cookies()).some((cookie) => cookie.name === 'sp_auth' && cookie.httpOnly));
  } finally {
    await context.close();
    await new Promise((resolve) => local.server.close(resolve));
  }
});

test('sketch, send, see reply, annotate it, send revision, approve a tool', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  page.on('dialog', (d) => d.accept());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.excalidraw canvas.interactive').waitFor();
  await page.waitForTimeout(500);

  await draw(page, [[150, 200], [300, 260], [420, 180], [520, 320]]);
  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.locator('.preview img').waitFor();
  await page.locator('.sheet textarea').fill('make a box');
  await page.getByRole('dialog', { name: 'Send to agent' }).getByLabel('Model', { exact: true }).selectOption('echo-small');
  await page.getByRole('dialog', { name: 'Send to agent' }).getByLabel('Effort', { exact: true }).selectOption('high');
  await page.getByRole('dialog', { name: 'Send to agent' }).getByRole('button', { name: 'Goal', exact: true }).click();
  await page.screenshot({ path: path.join(ARTIFACTS, 'send-sheet-goal.png') });
  await page.getByRole('dialog', { name: 'Send to agent' }).getByRole('button', { name: 'Goal', exact: true }).click();
  await page.screenshot({ path: path.join(ARTIFACTS, 'send-sheet.png') });
  await page.locator('.sheet .btn.primary').click();

  await page.locator('.turn.agent .md', { hasText: 'Echo: make a box {echo-small high}' }).waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('.turn.agent .model-tag').first().textContent(), 'echo-small · high');
  assert.equal(await page.locator('.turn.agent .thumb img').count(), 1, 'reply image shown');
  assert.equal(await page.locator('.turn.user .thumb img').count(), 1, 'sent sketch shown');
  await page.screenshot({ path: path.join(ARTIFACTS, 'reply.png') });

  // The canvas autosaves to the server.
  await page.waitForTimeout(2000);
  const sessionId = (await ctx.store.listSessions())[0].id;
  assert.ok(ctx.store.getScene(sessionId).elements.length >= 1, 'scene saved');

  // Annotate the reply image and send a revision; the agent resumes its conversation.
  await page.getByRole('button', { name: /Annotate image/ }).click();
  await page.waitForTimeout(800);
  await draw(page, [[200, 200], [260, 260]]);
  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.locator('.sheet textarea').fill('now red');
  assert.equal(await page.getByRole('dialog', { name: 'Send to agent' }).getByLabel('Effort', { exact: true }).inputValue(),
    'high', 'last choice remembered');
  await page.locator('.sheet .btn.primary').click();
  await page.locator('.turn.agent .md', { hasText: 'Echo: now red [resumed]' }).waitFor({ timeout: 10_000 });

  // A tool that needs permission pops a modal; Allow reaches the agent.
  const reply = page.getByLabel('Follow-up message');
  await reply.fill('run tests [approval]');
  await page.getByRole('button', { name: 'Replies' }).click();
  await page.getByRole('button', { name: 'Replies' }).click();
  assert.equal(await reply.inputValue(), 'run tests [approval]');
  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  await page.getByRole('alertdialog').waitFor({ timeout: 10_000 });
  await reply.fill('Draft while the agent works');
  assert.equal(await page.getByRole('button', { name: 'Queue', exact: true }).isEnabled(), true);
  await page.screenshot({ path: path.join(ARTIFACTS, 'approval.png') });
  // Plain HTTP mode can't save rules, so only certificate mode offers Always allow.
  assert.equal(await page.getByRole('button', { name: 'Always allow' }).count(), 0);
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await page.getByText('Echo (approved): run tests [approval] [resumed] {echo-small high}', { exact: true }).waitFor();
  assert.deepEqual(ctx.store.getSession(sessionId).turns.at(-2).images, []);
  await page.screenshot({ path: path.join(ARTIFACTS, 'final.png') });

  // Goal sends the message as a /goal; a goal needs text, and the toggle resets after sending.
  const goalToggle = page.getByRole('button', { name: 'Goal', exact: true });
  await reply.fill('');
  await goalToggle.click();
  assert.equal(await goalToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('button', { name: 'Set goal', exact: true }).isEnabled(), false);
  const colour = (locator) => locator.evaluate((el) => getComputedStyle(el).color);
  await page.waitForTimeout(300); // let the colour transition finish
  assert.notEqual(await colour(goalToggle), await colour(page.getByRole('button', { name: 'Attach files' })), 'Goal looks pressed');
  await reply.fill('the tests pass');
  await page.screenshot({ path: path.join(ARTIFACTS, 'goal-reply.png') });
  await page.getByRole('button', { name: 'Set goal', exact: true }).click();
  await page.getByText('Echo: the tests pass [goal] [resumed] {echo-small high}', { exact: true }).waitFor();
  assert.equal(ctx.store.getSession(sessionId).turns.at(-2).goal, true);
  await page.locator('.turn.user .check-in-label', { hasText: /^Goal$/ }).waitFor();
  assert.equal(await goalToggle.getAttribute('aria-pressed'), 'false');

  // History survives a reload.
  await page.reload();
  await page.locator('.turn.agent').nth(3).waitFor();
  assert.equal(await page.locator('.turn.agent').count(), 4);
  assert.deepEqual(errors, []);
  await context.close();
});

test('portrait phone-size layout still works', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.excalidraw canvas.interactive').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button', { name: 'Replies' }).click();
  await page.locator('.panel').waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'portrait.png') });
  await context.close();
});

test('Undo stays tappable above Replies and saves the revised sketch', async (t) => {
  const secure = await tabletFixture(t, { webDist: WEB_DIST });
  const session = secure.store.createSession({ title: 'Undo test', projectId: 'demo', agent: 'echo' });
  const context = await browser.newContext({
    ...TABLET, ignoreHTTPSErrors: true,
    clientCertificates: [{ origin: secure.origin, certPath: secure.file('tablet.pem'), keyPath: secure.file('tablet.key') }],
  });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${secure.origin}/?view=sketch&session=${session.id}&replies=0`);
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await page.locator('[data-testid="toolbar-freedraw"]:checked').waitFor({ state: 'attached', timeout: 5000 });
  assert.equal(await undo.evaluate((button) => getComputedStyle(button, '::after').content), '"Undo"');

  const saveAfter = async (action) => {
    const saved = page.waitForResponse((response) => response.url().endsWith(`/api/sessions/${session.id}/scene`)
      && response.request().method() === 'PUT' && response.ok(), { timeout: 5000 });
    await Promise.all([saved, action()]);
    return secure.store.getScene(session.id).elements.map(({ id }) => id);
  };
  const strokes = await saveAfter(async () => {
    await draw(page, [[320, 200], [410, 250]]);
    await draw(page, [[520, 220], [610, 270]]);
  });
  assert.equal(strokes.length, 2);
  await undo.tap({ trial: true, timeout: 3000 });
  await page.screenshot({ path: path.join(ARTIFACTS, 'undo-tablet.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Replies', exact: true }).tap();
  await page.locator('.panel').waitFor();
  const bounds = await undo.boundingBox();
  assert.ok(bounds.width >= 44 && bounds.height >= 44);
  await page.screenshot({ path: path.join(ARTIFACTS, 'undo-phone.png') });
  assert.deepEqual(await saveAfter(() => undo.tap()), strokes.slice(0, 1));
  assert.deepEqual(await saveAfter(() => redo.tap()), strokes);
});

test('handoff changes the harness and model in the same chat on tablet and phone', async (t) => {
  ctx.runs.adapters.receiver = { label: 'Receiver (test)', adapter: createEchoAdapter() };
  t.after(() => delete ctx.runs.adapters.receiver);
  const session = ctx.store.createSession({ title: 'Handoff test', projectId: 'scratch', agent: 'echo' });
  ctx.runs.submit(session.id, { text: 'Keep these notes' });
  await ctx.runs.idle(session.id);
  const context = await browser.newContext(TABLET);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.goto(`${base}/?view=sketch&session=${session.id}&replies=1`);
  // Force the plain-HTTP path the tablet takes: no clipboard API.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.getByRole('button', { name: 'Copy ref', exact: true }).tap();
  await page.locator('.toast', { hasText: `Copied Sketchpad chat ${session.id}` }).waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'chat-ref-tablet.png') });
  await page.getByRole('button', { name: 'Handoff', exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: 'Hand off chat' });
  const harness = sheet.getByLabel('Harness');
  await harness.selectOption('echo');
  await harness.selectOption('receiver');
  await sheet.getByLabel('Model', { exact: true }).selectOption('echo-small');
  await sheet.getByLabel('Effort', { exact: true }).selectOption('high');
  await sheet.getByLabel('Prompt (optional)').fill('Use the notes to check the build');
  await page.screenshot({ path: path.join(ARTIFACTS, 'handoff-tablet.png') });
  await sheet.getByRole('button', { name: 'Start handoff' }).tap();
  await sheet.waitFor({ state: 'hidden' });
  await page.getByText('Handoff to Receiver (test)', { exact: true }).waitFor();
  await page.getByText('Echo: Use the notes to check the build {echo-small high}', { exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByText('Echo: Keep these notes', { exact: true }).waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Agent', exact: true }).inputValue(), 'receiver');
  await page.getByLabel('Follow-up message').fill('Then write the summary');
  await page.getByRole('button', { name: 'Reply', exact: true }).tap();
  await page.getByText('Echo: Then write the summary [resumed] {echo-small high}', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Handoff', exact: true }).tap();
  assert.equal(await harness.inputValue(), 'echo');
  await page.screenshot({ path: path.join(ARTIFACTS, 'handoff-phone.png') });
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(ctx.store.getSession(session.id).agent, 'receiver');

  // Same harness: Fresh session is ticked by default and the run doesn't resume the old session.
  await page.getByRole('button', { name: 'Handoff', exact: true }).tap();
  await harness.selectOption('receiver');
  const fresh = sheet.getByRole('checkbox', { name: /Fresh session/ });
  assert.equal(await fresh.isChecked(), true);
  await harness.selectOption('echo');
  assert.equal(await fresh.isChecked(), false);
  await harness.selectOption('receiver');
  await sheet.getByLabel('Prompt (optional)').fill('Start clean');
  await page.screenshot({ path: path.join(ARTIFACTS, 'handoff-fresh-phone.png') });
  await sheet.getByRole('button', { name: 'Start handoff' }).tap();
  await sheet.waitFor({ state: 'hidden' });
  await page.getByText('Fresh session with Receiver (test)', { exact: true }).waitFor();
  await page.getByText('Echo: Start clean {echo-small high}', { exact: true }).waitFor();
});

test('a tablet can schedule and cancel a usage-limit continuation', async (t) => {
  const reset = Math.floor(Date.now() / 60_000) * 60_000 + 60 * 60_000;
  const resetClock = new Date(reset).toLocaleTimeString('en-US', {
    timeZone: 'Pacific/Auckland', hour: 'numeric', minute: '2-digit', hour12: true,
  });
  const session = ctx.store.createSession({ title: 'Usage limit', projectId: 'scratch', agent: 'echo' });
  session.agentSessions['echo:scratch'] = 'existing-conversation';
  session.turns.push({
    id: 'limit-reply', role: 'agent', status: 'error', agent: 'echo', projectId: 'scratch', log: [],
    text: `You've hit your 5-hour limit · resets ${resetClock} (Pacific/Auckland)`, createdAt: Date.now(),
  });
  ctx.store.saveSession(session);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: 'UTC' });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.goto(`${base}/?view=sketch&session=${session.id}&replies=1`);
  const open = page.getByRole('button', { name: 'Schedule continue', exact: true });
  await open.tap();
  const input = page.getByLabel('Send “Continue” at');
  assert.equal(await input.inputValue(), new Date(reset + 2 * 60_000).toISOString().slice(0, 16));
  await input.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ARTIFACTS, 'schedule-continue-phone.png') });

  const later = reset + 30 * 60_000;
  await input.fill(new Date(later).toISOString().slice(0, 16));
  await page.getByRole('button', { name: 'Schedule', exact: true }).tap();
  const cancel = page.getByRole('button', { name: 'Cancel schedule' });
  await cancel.waitFor();
  assert.equal(ctx.store.getSession(session.id).continuation.runAt, later);
  await page.reload();
  await cancel.tap();
  await open.waitFor();
  assert.equal(ctx.store.getSession(session.id).continuation, undefined);
});

test('dark theme by default, light theme persists after reload', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.excalidraw canvas.interactive').waitFor();
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  assert.equal(await theme(), 'dark');
  assert.ok(await page.locator('.excalidraw.theme--dark').count());
  await page.getByRole('button', { name: 'Light theme' }).click();
  assert.equal(await theme(), 'light');
  await page.reload();
  await page.locator('.excalidraw canvas.interactive').waitFor();
  assert.equal(await theme(), 'light');
  assert.equal(await page.locator('.excalidraw.theme--dark').count(), 0);
  await page.getByRole('button', { name: 'Replies' }).click();
  await page.screenshot({ path: path.join(ARTIFACTS, 'light-theme.png') });
  await page.getByRole('button', { name: 'Dark theme' }).click();
  assert.equal(await theme(), 'dark');
  await context.close();
});

test('the example assembly supports pins, capture, agent feedback and saved notes on a tablet', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  page.on('dialog', (d) => d.accept());
  const errors = [];
  const fresh = ctx.store.createSession({ projectId: 'parts', agent: 'echo', title: 'Phone stand review' });
  await page.addInitScript((id) => localStorage.setItem('sketchpad.session', id), fresh.id);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.topbar').waitFor();
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.getByRole('button', { name: /Phone stand.*Open example/ }).click();
  await page.getByRole('button', { name: 'Add pin', exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.model-tools button:nth-child(2)')?.disabled);
  await page.getByRole('button', { name: 'Add pin', exact: true }).click();
  const canvas = page.locator('.model-viewport canvas');
  const box = await canvas.boundingBox();
  await page.touchscreen.tap(box.x + box.width * .5, box.y + box.height * .5);
  await page.getByLabel('Pin comment').waitFor();
  await page.getByLabel('Pin comment').fill('Move this anchor outward');
  await page.getByRole('button', { name: 'Save notes', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Notes saved' }).waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'model-tablet.png') });
  const sessionId = await page.evaluate(() => localStorage.getItem('sketchpad.session'));
  const session = ctx.store.getSession(sessionId);
  assert.equal(session.projectId, 'scratch', 'opening the example moves the chat to scratch');
  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.getByText('Include Phone stand and saved pins').waitFor();
  await page.locator('.sheet textarea').fill('Fix the anchor');
  await page.locator('.sheet .btn.primary').click();
  await page.locator('.turn.agent .md', { hasText: 'Echo: Fix the anchor' }).waitFor();
  assert.equal(ctx.store.getSession(sessionId).turns[0].modelReview.pins[0].comment, 'Move this anchor outward');
  assert.equal(ctx.store.getSession(sessionId).turns[0].images.length, 1);
  await page.reload();
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.model-tools button:nth-child(2)')?.disabled);
  await page.locator('.model-pin-tabs button').first().click();
  assert.equal(await page.getByLabel('Pin comment').inputValue(), 'Move this anchor outward');
  await page.getByRole('button', { name: 'Sketch on view', exact: true }).click();
  await page.locator('.excalidraw canvas.interactive').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.getByText('Include Phone stand and saved pins').waitFor();
  await page.locator('.sheet textarea').fill('Use these arrows');
  await page.locator('.sheet .btn.primary').click();
  await page.locator('.turn.agent .md', { hasText: 'Echo: Use these arrows [resumed]' }).waitFor();
  await page.getByRole('button', { name: 'Open revised', exact: true }).click();
  await page.locator('.model-caption').filter({ hasText: /revised/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.model-tools button:nth-child(2)')?.disabled);
  assert.match(await page.locator('.model-caption').textContent(), /revised/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('model controls fit a 390px phone and support touch orbit without adding pins', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const fresh = ctx.store.createSession({ projectId: 'parts', agent: 'echo', title: 'Phone stand on phone' });
  await page.addInitScript((id) => localStorage.setItem('sketchpad.session', id), fresh.id);
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.getByRole('button', { name: /Phone stand.*Open example/ }).click();
  await page.waitForFunction(() => !document.querySelector('.model-tools button:nth-child(2)')?.disabled);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const box = await page.locator('.model-viewport canvas').boundingBox();
  assert.ok(box.height >= 180);
  await page.getByRole('button', { name: 'Add pin', exact: true }).click();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2 + 30, { steps: 10 });
  await page.mouse.up();
  assert.equal(await page.locator('.model-pin-tabs button').count(), 1, 'only the saved tablet pin is present');
  const client = await context.newCDPSession(page);
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 25, y: cy, id: 0 }, { x: cx + 25, y: cy, id: 1 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 50, y: cy, id: 0 }, { x: cx + 50, y: cy, id: 1 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await page.locator('.model-pin-tabs button').count(), 1, 'pinch does not add a pin');
  await page.screenshot({ path: path.join(ARTIFACTS, 'model-phone.png') });
  await context.close();
});

test('Check in now sends a booked check-in straight away', async (t) => {
  const session = ctx.store.createSession({ title: 'Check-in test', projectId: 'scratch', agent: 'echo' });
  ctx.runs.submit(session.id, { text: 'Start the render' });
  await ctx.runs.idle(session.id);
  const saved = ctx.store.getSession(session.id);
  saved.checkIn = { id: 'ci-test', turnId: saved.turns.at(-1).id, note: 'Check the render', runAt: Date.now() + 3_600_000, bookedAt: Date.now(),
    until: { pid: process.pid, file: 'C:/no-such-dir/agent.jsonl', contains: 'DONE', quietMinutes: 20 } };
  ctx.store.saveSession(saved);
  const context = await browser.newContext(TABLET);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.goto(`${base}/?view=sketch&session=${session.id}&replies=1`);
  await page.locator('.check-in', { hasText: 'Check the render' }).waitFor();
  await page.locator('.check-in', { hasText: `Agent checks back when process ${process.pid} exits, agent.jsonl contains DONE or agent.jsonl goes 20 min without changes, by` }).waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'check-in-now-tablet.png') });
  await page.getByRole('button', { name: 'Check in now' }).tap();
  await page.locator('.turn.user .check-in-label', { hasText: 'Check-in the agent booked: sent because Check in now was pressed' }).waitFor();
  await ctx.runs.idle(session.id);
  assert.equal(ctx.store.getSession(session.id).checkIn, undefined);
  await page.locator('.check-in').waitFor({ state: 'detached' });
});
