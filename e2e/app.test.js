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
import { makeGlb } from '../test/helpers/glb.js';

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
  fs.mkdirSync(path.join(parts, 'assets'));
  fs.writeFileSync(path.join(parts, 'assets', 'crate.glb'), makeGlb());
  fs.mkdirSync(path.join(parts, 'footage'));
  fs.copyFileSync(path.join(ROOT, 'test', 'fixtures', 'clip.webm'), path.join(parts, 'footage', 'walk.webm'));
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

/** The context bar is drawn, and its reading stays clear of the buttons beside it. */
async function assertContextMeterFits(page) {
  const fit = await page.locator('.panel-context').evaluate((panel) => {
    const box = (selector) => panel.querySelector(selector).getBoundingClientRect();
    const reading = document.createRange(); // the text itself, which can spill out of its element
    reading.selectNodeContents(panel.querySelector('.context-meter small'));
    return { bar: box('.context-bar').width, gap: box('.chat-ref-button').left - reading.getBoundingClientRect().right };
  });
  assert.ok(fit.bar >= 16 && fit.gap >= 0, JSON.stringify(fit));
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
    // Each header box holds its own readings and arrow, whatever the other boxes show.
    const spilling = () => page.locator('.usage-summary').evaluateAll((boxes) => boxes.filter((box) => {
      const { left, right } = box.getBoundingClientRect();
      const parts = [...box.querySelectorAll('.usage-reading, .usage-chevron')].map((part) => part.getBoundingClientRect());
      return parts.some((part, i) => part.left < left || part.right > right || (i && part.left < parts[i - 1].right));
    }).map((box) => box.textContent));
    assert.deepEqual(await spilling(), []);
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
    assert.deepEqual(await spilling(), []);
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
    await assertContextMeterFits(page);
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
    const labels = await page.locator('[data-kind=subscription] .usage-reading > span:first-child')
      .evaluateAll(nodes => nodes.map(node => node.scrollWidth <= node.clientWidth));
    assert.deepEqual(labels, [true, true, true]);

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

test('a scheduled task is planned at once, takes answers, runs, and fits a phone', async (t) => {
  const secure = await tabletFixture(t, { webDist: WEB_DIST });
  const certificate = [{ origin: secure.origin, certPath: secure.file('tablet.pem'), keyPath: secure.file('tablet.key') }];
  const context = await browser.newContext({ ...TABLET, ignoreHTTPSErrors: true, clientCertificates: certificate });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`${secure.origin}/?view=projects&project=demo`);
    await page.getByLabel('What should the agent do in demo?').fill('Tidy the bench notes');
    const run = page.getByRole('combobox', { name: 'Run', exact: true });
    await run.selectOption('once');
    assert.match(await page.getByLabel('Run at').inputValue(), /T06:00$/);
    await run.selectOption('recurring');
    await page.getByRole('combobox', { name: 'Days' }).selectOption('chosen');
    await page.getByRole('button', { name: 'Sat', exact: true }).click();
    await page.getByRole('button', { name: 'Schedule', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACTS, 'schedule-form.png') });
    await page.getByRole('button', { name: 'Schedule', exact: true }).click();

    const card = page.getByRole('article', { name: 'Scheduled: Tidy the bench notes' });
    await card.getByText('1 question', { exact: true }).waitFor();
    await card.getByText(/Mon, Tue, Wed, Thu, Fri, Sat at 6:00/).waitFor();
    await card.getByText("If you don't answer: The newest ones.").waitFor();
    assert.equal(await page.locator('.view-count').innerText(), '1');
    await page.screenshot({ path: path.join(ARTIFACTS, 'schedule-card.png') });

    await card.getByLabel(/Which notes come first/).fill('The oldest');
    await card.getByRole('button', { name: 'Save answers' }).click();
    await page.locator('.view-count').waitFor({ state: 'detached' });
    assert.equal(secure.schedules.list()[0].plan.questions[0].answer, 'The oldest');

    await card.getByText('Plan', { exact: true }).click();
    await card.getByRole('button', { name: 'Edit plan' }).click();
    await card.getByRole('textbox', { name: 'Plan', exact: true }).fill('1. Only the oldest notes');
    await card.getByRole('button', { name: 'Save plan' }).click();
    await card.getByText('Plan (edited by you)').waitFor();
    await card.getByRole('button', { name: 'Run now' }).click();
    await card.getByText('Echo: Tidy the bench notes').waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'schedule-ran.png'), fullPage: true });

    // The planning chat shows the same card, so an answer can go in from either place.
    await card.getByRole('button', { name: 'Planning chat' }).click();
    await page.getByText('Planning a scheduled task').waitFor();
    await page.getByRole('article', { name: 'Scheduled: Tidy the bench notes' }).waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'schedule-chat.png') });

    const { id } = secure.schedules.list()[0];
    secure.schedules.replan(id);
    await secure.runs.idle(secure.schedules.get(id).plan.sessionId);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`${secure.origin}/?view=projects&project=demo`);
    await card.getByText('1 question', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scrolling on a phone');
    await page.screenshot({ path: path.join(ARTIFACTS, 'schedule-phone.png') });

    page.once('dialog', (dialog) => dialog.accept());
    await card.getByRole('button', { name: 'Cancel task' }).click();
    await card.waitFor({ state: 'detached' });
    assert.deepEqual(secure.schedules.list(), []);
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

  await draw(page, [[400, 200], [550, 260], [670, 180], [770, 320]]); // clear of Excalidraw's tool panel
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
  await draw(page, [[450, 200], [510, 260]]);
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
  await assertContextMeterFits(page);

  // Controlling an app: a single Allow and no Always allow. Plain HTTP mode saves no rule, so the next reply asks again.
  for (const first of [true, false]) {
    await page.getByRole('alertdialog').waitFor({ state: 'detached' });
    await reply.fill(`print ${first ? 'one' : 'two'} [app]`);
    await page.getByRole('button', { name: 'Reply', exact: true }).click();
    const card = page.getByRole('alertdialog');
    await card.getByRole('heading', { name: /wants to control Paint on the PC/ }).waitFor();
    await card.getByText('This holds until the current reply ends.', { exact: false }).waitFor();
    assert.equal(await card.getByRole('button', { name: 'Always allow' }).count(), 0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'approval-app.png') });
    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await page.getByText(`Echo (app allowed): print ${first ? 'one' : 'two'} [app]`).waitFor();
  }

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
  await page.locator('.turn.agent').nth(5).waitFor();
  assert.equal(await page.locator('.turn.agent').count(), 6);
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

test('on a wide screen Replies spans the full width and leaves the sketch its full width too', async () => {
  const session = ctx.store.createSession({ title: 'Wide chat', projectId: 'scratch', agent: 'echo' });
  ctx.runs.submit(session.id, { text: 'Start here' });
  await ctx.runs.idle(session.id);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.excalidraw canvas.interactive').waitFor();
  await page.goto(`${base}/?view=sketch&session=${session.id}&replies=1`);
  const box = (selector) => page.locator(selector).boundingBox();
  await page.locator('.turn.agent').waitFor();
  const panel = await box('.panel');
  assert.deepEqual([panel.x, panel.width, panel.y + panel.height], [0, 1280, 800]);
  assert.equal((await box('.canvas')).width, 1280);
  await page.screenshot({ path: path.join(ARTIFACTS, 'replies-wide.png') });

  // A height dragged in portrait is taller than this screen: the grip has to stay on it.
  await page.evaluate(() => localStorage.setItem('sketchpad.sheetHeight', '1100'));
  await page.reload();
  await page.locator('.turn.agent').waitFor();
  assert.ok((await box('.sheet-grip')).y > (await box('.workspace')).y, 'grip is reachable');
  await page.evaluate(() => localStorage.removeItem('sketchpad.sheetHeight'));
  await page.reload();
  await page.locator('.turn.agent').waitFor();

  // Keyboard open in landscape: the sheet takes what is left.
  await page.setViewportSize({ width: 1280, height: 380 });
  await assertReplyFitsViewport(page, { inline: true });
  await page.screenshot({ path: path.join(ARTIFACTS, 'replies-wide-keyboard.png') });
  const thread = (await box('.panel .thread')).height;
  assert.ok(thread >= 150, `thread is ${thread}px`);
  await page.setViewportSize({ width: 1280, height: 800 });

  // The sheet would cover a model, so opening Models puts it away.
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.locator('.panel').waitFor({ state: 'hidden' });
  await context.close();
});

test('Replies docks at a side when dragged there, resizes, and goes back to the bottom', async () => {
  const session = ctx.store.createSession({ title: 'Docked chat', projectId: 'scratch', agent: 'echo' });
  ctx.runs.submit(session.id, { text: 'Start here' });
  await ctx.runs.idle(session.id);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.excalidraw canvas.interactive').waitFor();
  await page.goto(`${base}/?view=sketch&session=${session.id}&replies=1`);
  await page.locator('.turn.agent').waitFor();
  const box = (selector) => page.locator(selector).boundingBox();
  const drag = async (grip, x, y, { shot } = {}) => {
    const from = await box(`${grip} span`);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    if (shot) await page.screenshot({ path: path.join(ARTIFACTS, shot) });
    await page.mouse.up();
  };
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 12, `${actual} is not about ${expected}`);

  await drag('.sheet-grip', 1260, 400, { shot: 'dock-hint.png' });
  await page.locator('.panel.dock-right').waitFor();
  assert.equal(await page.locator('.dock-hint').count(), 0);
  let panel = await box('.panel'), canvas = await box('.canvas');
  assert.deepEqual([panel.x + panel.width, canvas.x, canvas.width], [1280, 0, 1280 - panel.width]);
  assert.equal(panel.y + panel.height, 800);

  // The inner edge sets the width, and leaves some sketch however far it goes.
  await drag('.sheet-grip-side', 610, 400);
  near((await box('.panel')).width, 680);
  await page.screenshot({ path: path.join(ARTIFACTS, 'dock-right.png') });
  await drag('.sheet-grip-side', 5, 400);
  assert.equal((await box('.panel')).width, 1040);
  await drag('.sheet-grip-side', 790, 400);

  // Side by side, a model doesn't need the chat out of the way.
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.locator('.models-workspace').waitFor();
  assert.equal(await page.locator('.panel.dock-right').count(), 1);
  await page.getByRole('button', { name: 'Sketch', exact: true }).click();

  await drag('.sheet-grip', 15, 400);
  await page.locator('.panel.dock-left').waitFor();
  panel = await box('.panel'); canvas = await box('.canvas');
  assert.deepEqual([panel.x, canvas.x], [0, panel.width]);
  near(panel.width, 500);
  await page.screenshot({ path: path.join(ARTIFACTS, 'dock-left.png') });

  await page.reload();
  await page.locator('.panel.dock-left').waitFor();
  near((await box('.panel')).width, 500);

  // Too narrow for a column: the sheet is back until there is room again.
  await page.setViewportSize({ width: 800, height: 1200 });
  await page.locator('.panel.dock-bottom').waitFor();
  assert.equal((await box('.panel')).width, 800);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('.panel.dock-left').waitFor();

  await drag('.sheet-grip', 640, 780);
  await page.locator('.panel.dock-bottom').waitFor();
  assert.equal((await box('.panel')).width, 1280);
  await drag('.sheet-grip', 640, 250);
  near((await box('.panel')).y, 240);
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
  // The chat opened by sending stays open over the model until Replies is tapped.
  await page.locator('.turn.agent .md', { hasText: 'Echo: Fix the anchor' }).waitFor();
  await page.getByRole('button', { name: 'Replies', exact: true }).click();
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
  const pins = await page.locator('.model-pin-tabs button').count(); // another test may have saved one
  await page.getByRole('button', { name: 'Add pin', exact: true }).click();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2 + 30, { steps: 10 });
  await page.mouse.up();
  assert.equal(await page.locator('.model-pin-tabs button').count(), pins, 'orbiting does not add a pin');
  const client = await context.newCDPSession(page);
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 25, y: cy, id: 0 }, { x: cx + 25, y: cy, id: 1 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 50, y: cy, id: 0 }, { x: cx + 50, y: cy, id: 1 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await page.locator('.model-pin-tabs button').count(), pins, 'pinch does not add a pin');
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

test('a textured, animated GLB plays, pauses and keeps the pose a pin was placed on', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fresh = ctx.store.createSession({ projectId: 'parts', agent: 'echo', title: 'Crate review' });
  await page.addInitScript((id) => localStorage.setItem('sketchpad.session', id), fresh.id);
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.locator('.model-file-list button', { hasText: 'assets/crate.glb' }).click();
  await page.waitForFunction(() => !document.querySelector('.model-tools button:nth-child(2)')?.disabled);
  await page.locator('.model-caption', { hasText: 'crate · m · Y up' }).waitFor();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const time = page.getByTestId('clip-time');
  assert.equal(await time.textContent(), '0.00 s');
  // The embedded texture is drawn: the box shows its orange squares, not a flat material colour.
  const orange = await page.locator('.model-viewport canvas').evaluate((canvas) => {
    const copy = document.createElement('canvas');
    copy.width = canvas.width; copy.height = canvas.height;
    const g = copy.getContext('2d');
    g.drawImage(canvas, 0, 0);
    const { data } = g.getImageData(0, 0, copy.width, copy.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 16) if (data[i] > 140 && data[i + 1] > 50 && data[i + 1] < 150 && data[i + 2] < 90) count++;
    return count;
  });
  assert.ok(orange > 200, `texture visible (${orange} orange samples)`);

  await page.screenshot({ path: path.join(ARTIFACTS, 'glb-tablet.png') });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction(() => parseFloat(document.querySelector('[data-testid=clip-time]').textContent) > 0.2);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const paused = await time.textContent();
  await page.waitForTimeout(250);
  assert.equal(await time.textContent(), paused, 'pause holds the pose');

  await page.getByRole('slider', { name: 'Animation time' }).fill('0.5');
  assert.equal(await time.textContent(), '0.50 s');
  await page.getByRole('button', { name: 'Add pin', exact: true }).click();
  const box = await page.locator('.model-viewport canvas').boundingBox();
  await page.touchscreen.tap(box.x + box.width * .5, box.y + box.height * .5);
  await page.getByLabel('Pin comment').fill('Round this corner');
  assert.match(await page.locator('.model-pin-editor p').textContent(), /m in the GLB frame\) · saved at Turn 0\.50 s/);
  await page.getByRole('button', { name: 'Save notes', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Notes saved' }).waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'glb-pin.png') });

  await page.getByRole('slider', { name: 'Animation time' }).fill('0');
  await page.locator('.model-pin-tabs button').first().click();
  assert.equal(await time.textContent(), '0.50 s', 'choosing the pin returns to its pose');
  assert.deepEqual(errors, []);
  await context.close();
});

test('a project video plays, takes a range note with a marked spot and a still, and sends the notes', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fresh = ctx.store.createSession({ projectId: 'parts', agent: 'echo', title: 'Walk review' });
  await page.addInitScript((id) => localStorage.setItem('sketchpad.session', id), fresh.id);
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.getByRole('button', { name: 'Videos', exact: true }).click();
  await page.locator('.model-file-list button', { hasText: 'footage/walk.webm' }).click();
  const play = page.getByRole('button', { name: 'Play', exact: true });
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('.video-tools button')].find((b) => b.textContent === 'Play');
    return button && !button.disabled;
  });
  const time = page.getByTestId('video-time');
  assert.equal(await time.textContent(), '0:00.00');

  await play.click();
  await page.waitForFunction(() => document.querySelector('[data-testid=video-time]').textContent > '0:00.30');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
  await page.waitForTimeout(100); // the player reports its settled position just after pausing
  const paused = await time.textContent();
  await page.waitForTimeout(300);
  assert.equal(await time.textContent(), paused, 'pause holds the frame');

  const slider = page.getByRole('slider', { name: 'Video time' });
  await slider.fill('1');
  await page.locator('[data-testid=video-time]', { hasText: '0:01.00' }).waitFor();
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await page.getByLabel('Note comment').fill('Foot slides on this step');
  assert.equal(await page.getByTestId('note-time').textContent(), 'At 0:01.00');
  // Tap the picture a quarter in and three quarters down to mark the spot.
  const frame = await page.getByTestId('video-frame').boundingBox();
  await page.touchscreen.tap(frame.x + frame.width * .25, frame.y + frame.height * .75);
  await page.locator('.video-spot').waitFor();
  assert.match(await page.getByTestId('note-time').textContent(), /spot marked/);

  await slider.fill('2');
  await page.locator('[data-testid=video-time]', { hasText: '0:02.00' }).waitFor();
  await page.getByRole('button', { name: 'End here', exact: true }).click();
  assert.match(await page.getByTestId('note-time').textContent(), /^0:01\.00 to 0:02\.00/);
  await page.getByRole('status').filter({ hasText: 'Notes saved' }).waitFor();
  const video = ctx.runs.videos.list(fresh).find((v) => v.description === 'footage/walk.webm');
  await page.waitForFunction(() => document.querySelector('.video-mark.range'));
  const review = ctx.runs.videos.review(fresh, video);
  assert.equal(review.notes.length, 1);
  const [note] = review.notes;
  assert.equal(note.start, 1); assert.equal(note.end, 2);
  assert.ok(Math.abs(note.x - .25) < .02 && Math.abs(note.y - .75) < .02, `spot at ${note.x}, ${note.y}`);
  assert.ok(note.hasStill, 'a still of the paused frame was saved');
  const still = fs.readFileSync(ctx.runs.videos.stillPath(fresh, video, note.id));
  assert.ok(still.length > 1000 && still[0] === 0xff && still[1] === 0xd8, 'the still is a real JPEG');
  await page.screenshot({ path: path.join(ARTIFACTS, 'video-note.png') });

  // Choosing the note returns to its start frame.
  await slider.fill('0');
  await page.locator('[data-testid=video-time]', { hasText: '0:00.00' }).waitFor();
  await page.locator('.model-pin-tabs button').first().click();
  await page.locator('[data-testid=video-time]', { hasText: '0:01.00' }).waitFor();

  await page.getByRole('button', { name: /^Send$/ }).click();
  await page.locator('.review-attachment', { hasText: 'Include walk and its notes' }).waitFor();
  await page.locator('.sheet textarea').fill('Fix the foot slide');
  await page.locator('.sheet .btn.primary').click();
  await page.locator('.turn.agent .md', { hasText: 'Echo: Fix the foot slide' }).waitFor();
  await page.locator('.turn-model-review', { hasText: '1 video note' }).waitFor();
  const sent = ctx.store.getSession(fresh.id).turns[0].videoReview;
  const snapshot = JSON.parse(fs.readFileSync(ctx.store.filePath(fresh.id, sent.snapshotFile)));
  assert.equal(snapshot.notes[0].comment, 'Foot slides on this step');
  assert.ok(fs.existsSync(snapshot.notes[0].still));
  assert.equal(snapshot.currentTime, 1);
  assert.ok(Math.abs(snapshot.duration - 3) < .1, `duration ${snapshot.duration}`);
  await page.screenshot({ path: path.join(ARTIFACTS, 'video-sent.png') });
  assert.deepEqual(errors, []);
  await context.close();
});

test('a clip uploaded from the tablet opens in Videos', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fresh = ctx.store.createSession({ projectId: 'parts', agent: 'echo', title: 'Upload review' });
  await page.addInitScript((id) => localStorage.setItem('sketchpad.session', id), fresh.id);
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.getByRole('button', { name: 'Videos', exact: true }).click();
  await page.getByLabel('Upload a video file').setInputFiles(path.join(ROOT, 'test', 'fixtures', 'clip.webm'));
  await page.locator('.video-stage .model-caption', { hasText: /^clip-/ }).waitFor();
  await page.waitForFunction(() => document.querySelector('.video-stage video')?.readyState >= 1);
  assert.equal(await page.locator('.video-timeline output.muted').textContent(), '0:03.00');
  assert.equal(ctx.store.getSession(fresh.id).reviewVideoId, (await page.getByLabel('Video', { exact: true }).inputValue()));
  assert.deepEqual(errors, []);
  await context.close();
});

test('the camera button takes a photo or picks from the gallery, for messages and the sketch', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const session = ctx.store.createSession({ projectId: 'parts', agent: 'echo', title: 'Photo test' });
  await page.addInitScript((id) => localStorage.setItem('sketchpad.session', id), session.id);
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.excalidraw canvas.interactive').waitFor();
  const photo = { name: 'image.jpg', mimeType: 'image/jpeg', buffer: await page.screenshot({ type: 'jpeg' }) };

  const header = page.locator('.topbar');
  /** Tap the camera button, check the menu is on screen, choose, and return the file chooser it opened. */
  const choose = async (scope, name, choice, shot) => {
    await scope.getByRole('button', { name, exact: true }).click();
    const menu = page.locator('.photo-menu');
    const box = await menu.boundingBox(), view = page.viewportSize();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, JSON.stringify(box));
    if (shot) await page.screenshot({ path: path.join(ARTIFACTS, shot) });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), menu.getByRole('button', { name: choice }).click()]);
    await menu.waitFor({ state: 'detached' });
    const input = chooser.element();
    // Messages take clips from the gallery too. The canvas only takes pictures.
    assert.equal(await input.getAttribute('accept'), choice === 'Gallery' && scope !== header ? 'image/*,video/*' : 'image/*');
    assert.equal(await input.getAttribute('capture'), choice === 'Take photo' ? 'environment' : null);
    return chooser;
  };

  // Top bar: the photo lands on the canvas.
  await (await choose(header, 'Add a photo to the sketch', 'Take photo', 'photo-menu-sketch.png')).setFiles(photo);
  await page.waitForTimeout(2000); // autosave
  assert.deepEqual(ctx.store.getScene(session.id).elements.map((e) => e.type), ['image']);

  // Send sheet: a snap and two gallery pictures. Backdrop tap closes only the menu.
  await page.getByRole('button', { name: /^Send$/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Send to agent' });
  await sheet.getByRole('button', { name: 'Add a photo or video', exact: true }).click();
  await page.mouse.click(5, 5);
  await page.locator('.photo-menu').waitFor({ state: 'detached' });
  assert.equal(await sheet.count(), 1, 'sheet stays open');
  await (await choose(sheet, 'Add a photo or video', 'Take photo', 'photo-menu-send.png')).setFiles(photo);
  const gallery = await choose(sheet, 'Add a photo or video', 'Gallery');
  assert.equal(gallery.isMultiple(), true);
  await gallery.setFiles([{ ...photo, name: 'bench.jpg' }, { ...photo, name: 'mount.jpg' }]);
  await sheet.locator('.attach-chip').nth(2).waitFor();
  await sheet.locator('textarea').fill('look at these');
  await sheet.locator('.btn.primary').click();
  await page.locator('.turn.agent .md', { hasText: 'Echo: look at these' }).waitFor({ timeout: 10_000 });
  const names = ctx.store.getSession(session.id).turns[0].files.map((f) => f.name);
  assert.match(names[0], /^photo-\d+\.jpg$/);
  assert.deepEqual(names.slice(1), ['bench.jpg', 'mount.jpg']);

  // Reply box, on a tablet and on phones: every button still shares one row.
  const reply = page.locator('.reply-form');
  for (const [width, height, shot] of [[1024, 768, 'photo-menu-reply.png'], [390, 844, 'photo-menu-phone.png'], [360, 740, null]]) {
    await page.setViewportSize({ width, height });
    await assertReplyFitsViewport(page);
    await (await choose(reply, 'Add a photo or video', 'Take photo', shot)).setFiles(photo);
  }
  assert.equal(await page.locator('.panel .attach-chip').count(), 3);
  assert.deepEqual(errors, []);
  await context.close();
});

test('videos attach from the gallery and the file picker, and large ones show upload progress', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  const errors = [], alerts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { alerts.push(d.message()); d.accept(); });
  const session = ctx.store.createSession({ projectId: 'parts', agent: 'echo', title: 'Video attachments' });
  await page.addInitScript((id) => localStorage.setItem('sketchpad.session', id), session.id);
  await page.goto(`${base}/pair?token=${ctx.auth.token}`);
  await page.locator('.excalidraw canvas.interactive').waitFor();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-clips-'));
  const small = path.join(ROOT, 'test', 'fixtures', 'clip.webm');
  // The same playable clip padded past the old 25 MB limit.
  const large = path.join(dir, 'holiday.webm');
  fs.copyFileSync(small, large);
  fs.truncateSync(large, 40 * 1024 * 1024);

  await page.getByRole('button', { name: /^Send$/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Send to agent' });
  await sheet.getByRole('button', { name: 'Add a photo or video' }).click();
  const [gallery] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.photo-menu').getByRole('button', { name: 'Gallery' }).click()]);
  await gallery.setFiles(small);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), sheet.getByRole('button', { name: 'Attach files' }).click()]);
  await picker.setFiles(large);
  await sheet.locator('.attach-chip', { hasText: 'holiday.webm' }).waitFor();
  assert.equal(await sheet.locator('.attach-chip').count(), 2);

  // Hold the upload so the progress readout can be seen.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/uploads', async (route) => { await held; await route.continue(); });
  await sheet.locator('textarea').fill('watch these');
  await sheet.locator('.btn.primary').click();
  await sheet.getByRole('status').filter({ hasText: /^Uploading \d+%$/ }).waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'video-attach-uploading.png') });
  release();
  await page.locator('.turn.agent .md', { hasText: 'Echo: watch these' }).waitFor({ timeout: 20_000 });
  const files = ctx.store.getSession(session.id).turns[0].files;
  assert.deepEqual(files.map((f) => f.name), ['clip.webm', 'holiday.webm']);
  assert.equal(fs.statSync(ctx.store.filePath(session.id, files[1].file)).size, 40 * 1024 * 1024);
  await page.screenshot({ path: path.join(ARTIFACTS, 'video-attach-sent.png') });

  // The sent clip opens in Videos from the thread.
  await page.getByRole('button', { name: 'Review holiday.webm' }).click();
  await page.waitForFunction(() => document.querySelector('.video-stage video')?.readyState >= 1);
  assert.deepEqual(alerts, []);
  assert.deepEqual(errors, []);
  await context.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('enrolled Android phone opens Projects and connects at 360px', async t => {
  const secure = await tabletFixture(t, { webDist: WEB_DIST, devices: ['tablet', 'phone'] });
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true,
    clientCertificates: [{ origin: secure.origin, certPath: secure.file('phone.pem'), keyPath: secure.file('phone.key') }],
  });
  try {
    const page = await context.newPage();
    await page.goto(secure.origin);
    await page.locator('.dot.online').waitFor();
    await page.getByRole('button', { name: 'demo', exact: true }).tap();
    await page.getByRole('heading', { name: 'Build status' }).waitFor();
    await page.screenshot({ path: path.join(ARTIFACTS, 'projects-phone.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await context.close();
  }
});

test('the main chat plans, starts a suggestion, links to chats and clears the To read list', async (t) => {
  const adapter = createEchoAdapter({ delayMs: 100 });
  const { start } = adapter;
  let shed;
  adapter.start = (input) => {
    if (!input.mainChat) return start(input);
    const tool = (name, args) => fetch(input.mainChat.url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: input.approval.secret, tool: name, args }),
    });
    const plan = input.text === 'Daily plan';
    const reply = plan
      ? `**Needs you**\n- [Shed interior](chat:${shed.id}): do you want a door on the north wall?\n\n**Finished**\n- Battery log checked. All six cells are healthy.`
      : input.text.startsWith('Finished:') ? 'The battery check is done.'
        : input.text === 'What is running?' ? 'Nothing is running.' : 'I will leave demo out until January.';
    const done = (async () => {
      if (plan) await tool('suggest', { items: [
        { title: 'Check the battery log', why: 'Yesterday\'s flight ended at 12%.', project: 'demo', text: 'Check the battery log for weak cells' },
        { title: 'Add the door', why: 'The interior is waiting on it.', chat: shed.id, text: 'Yes, add a door on the north wall' },
      ] });
      else await tool('save_notes', { text: 'Leave demo out until January.' });
      input.onEvent({ type: 'result', text: reply, isError: false });
      return { code: 0 };
    })();
    return { cancel() {}, done };
  };
  const secure = await tabletFixture(t, { webDist: WEB_DIST, adapters: { echo: { label: 'Echo (test)', adapter } } });
  shed = secure.store.createSession({ title: 'Build out the shed interior', projectId: 'demo', agent: 'echo' });
  const other = secure.store.createSession({ title: 'Flight footage', projectId: 'demo', agent: 'echo' });
  for (const chat of [shed, other]) {
    secure.runs.submit(chat.id, { text: 'Go' });
    await secure.runs.idle(chat.id);
  }
  const certificates = (name) => [{ origin: secure.origin, certPath: secure.file(`${name}.pem`), keyPath: secure.file(`${name}.key`) }];
  const context = await browser.newContext({ ...TABLET, ignoreHTTPSErrors: true, clientCertificates: certificates('tablet') });
  t.after(() => context.close());
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const button = (name, options = { exact: true }) => page.getByRole('button', { name, ...options });
  await page.goto(`${secure.origin}/?view=sketch&session=${other.id}&replies=0`);
  await button('Main').tap();
  await page.getByText('Ask what your chats are doing').waitFor();
  assert.equal(new URL(page.url()).search, '?view=main');
  assert.equal(await button('Goal').count(), 0);

  await button('Plan now').tap();
  await page.getByText('do you want a door on the north wall?').waitFor();
  await page.getByRole('listitem').filter({ hasText: 'Add the door' }).getByText('continues “Build out the shed interior”').waitFor();
  assert.equal(await page.locator('.main-next-plan').innerText(), '', 'no daily plan unless a time is set');
  await page.screenshot({ path: path.join(ARTIFACTS, 'main-chat-tablet.png') });

  // Starting one runs it in its project; the main chat then reports that it finished.
  const card = page.getByRole('listitem').filter({ hasText: 'Check the battery log' });
  await card.getByRole('button', { name: 'Start' }).tap();
  await card.getByRole('button', { name: 'Open' }).waitFor();
  await page.getByText('The battery check is done.').waitFor({ timeout: 15_000 });

  await button(/^To read/, {}).tap();
  await page.screenshot({ path: path.join(ARTIFACTS, 'main-chat-unread-tablet.png') });
  await button('Mark Flight footage as read').tap();
  await button('Mark Flight footage as read').waitFor({ state: 'detached' });
  await button(/^To read/, {}).tap();

  await page.getByLabel('Follow-up message').fill('Leave demo out until January');
  await button('Send').tap();
  await page.getByText('I will leave demo out until January.').waitFor();
  await button('Notes').tap();
  await page.locator('.main-notes', { hasText: 'Leave demo out until January.' }).waitFor();

  // A chat link opens that chat; Back returns to the main chat, and Sketch to the last sketch.
  await page.getByRole('link', { name: 'Shed interior' }).tap();
  await page.locator('.session-title', { hasText: 'Build out the shed interior' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('session'), shed.id);
  await page.goBack();
  await page.getByText('do you want a door on the north wall?').waitFor();
  await page.reload();
  await page.getByText('do you want a door on the north wall?').waitFor();
  await button('Sketch').tap();
  await page.locator('.session-title', { hasText: 'Build out the shed interior' }).waitFor();
  await button('Sketches').tap();
  await page.locator('.session-list').waitFor();
  assert.equal(await page.locator('.session-list').getByText('Main chat', { exact: true }).count(), 0);

  const phone = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true, clientCertificates: certificates('tablet') });
  t.after(() => phone.close());
  const small = await phone.newPage();
  await small.goto(`${secure.origin}/?view=main`);
  await small.getByText('do you want a door on the north wall?').waitFor();
  await small.screenshot({ path: path.join(ARTIFACTS, 'main-chat-phone.png') });
  assert.ok(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
  const views = await small.locator('.view-switch .btn').evaluateAll((all) => all.map((b) => ({ top: b.getBoundingClientRect().top, clipped: b.scrollWidth > b.clientWidth + 1 })));
  assert.ok(views.every((v) => v.top === views[0].top && !v.clipped), JSON.stringify(views));
  assert.deepEqual(problems, []);
});

test('a chat starts helpers that show above it, in Projects and in the drawer, and hears their results', async (t) => {
  const adapter = createEchoAdapter({ delayMs: 100 });
  const { start } = adapter;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  adapter.start = (input) => {
    if (!['Split the job', 'Sand the hull'].includes(input.text)) return start(input);
    const done = (async () => {
      if (input.text === 'Sand the hull') await held;
      else for (const [title, text] of [['Hull', 'Sand the hull'], ['Rigging', 'Check the ropes']]) {
        const res = await fetch(input.helpers.url, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ secret: input.helpers.secret, tool: 'start_helper', args: { title, text, own_copy: false } }) });
        assert.equal(res.status, 200);
      }
      input.onEvent({ type: 'result', text: input.text === 'Split the job' ? 'Two helpers are working.' : 'Sanded.', isError: false });
      return { code: 0 };
    })();
    return { cancel() { release(); }, done };
  };
  const secure = await tabletFixture(t, { webDist: WEB_DIST, adapters: { echo: { label: 'Echo (test)', adapter } } });
  secure.helpers.gatherMs = 100;
  const lead = secure.store.createSession({ title: 'Refit the boat', projectId: 'demo', agent: 'echo' });
  const context = await browser.newContext({ ...TABLET, ignoreHTTPSErrors: true,
    clientCertificates: [{ origin: secure.origin, certPath: secure.file('tablet.pem'), keyPath: secure.file('tablet.key') }] });
  t.after(() => context.close());
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(`${secure.origin}/?view=sketch&session=${lead.id}&replies=1`);
  secure.runs.submit(lead.id, { text: 'Split the job' });
  const list = page.getByRole('list', { name: 'Helpers' });
  const summary = page.getByRole('button', { name: /^Helpers/ });
  await summary.tap();
  await list.getByRole('button', { name: /^Hull.*working/ }).waitFor();
  await list.getByRole('button', { name: /^Rigging.*finished/ }).waitFor();
  await page.getByText('Sent by Sketchpad: results from helpers').waitFor();
  await page.getByText('1 working, 1 finished').waitFor();
  await page.screenshot({ path: path.join(ARTIFACTS, 'helpers-tablet.png') });
  await summary.tap();
  await page.screenshot({ path: path.join(ARTIFACTS, 'helpers-tablet-folded.png') });

  await page.getByRole('button', { name: 'Projects', exact: true }).tap();
  const nested = page.locator('.helper-rows');
  await nested.getByText('2 helpers, 1 working').waitFor();
  await nested.getByRole('button', { name: /^Hull/ }).first().waitFor();
  await nested.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ARTIFACTS, 'helpers-projects.png') });
  await nested.getByRole('button', { name: /^Hull/ }).first().tap();
  await page.getByText('Sent by the chat that started this helper').waitFor();
  await page.getByRole('button', { name: 'Sketches', exact: true }).tap();
  assert.equal(await page.locator('.session-list .helper-session').count(), 2);
  await page.locator('.drawer').getByRole('button', { name: 'Close' }).tap();

  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByRole('button', { name: 'Helper of Refit the boat' }).tap();
  await summary.tap();
  await list.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'fits a phone');
  await page.screenshot({ path: path.join(ARTIFACTS, 'helpers-phone.png') });
  await list.getByRole('button', { name: 'Stop Hull' }).tap();
  await page.getByText('2 finished').or(page.getByText('1 finished, 1 stopped')).waitFor();
  assert.deepEqual(problems, []);
});

test('unsent text survives a reload, another chat and a closed sheet, and clears once sent', async () => {
  const first = ctx.store.createSession({ title: 'Draft one', projectId: 'scratch', agent: 'echo' });
  const second = ctx.store.createSession({ title: 'Draft two', projectId: 'scratch', agent: 'echo' });
  for (const s of [first, second]) { ctx.runs.submit(s.id, { text: 'Start' }); await ctx.runs.idle(s.id); }
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  try {
    await page.goto(`${base}/pair?token=${ctx.auth.token}`);
    const open = (id) => page.goto(`${base}/?view=sketch&session=${id}&replies=1`);
    const box = page.getByLabel('Follow-up message');
    await open(first.id);
    await box.fill('Half a thought');
    await page.reload();
    await box.waitFor();
    assert.equal(await box.inputValue(), 'Half a thought');
    await page.getByRole('button', { name: 'Sketches' }).click();
    await page.locator('.session-item', { hasText: 'Draft two' }).click();
    await page.locator('.session-title', { hasText: 'Draft two' }).waitFor();
    assert.equal(await box.inputValue(), '');
    await box.fill('For the other chat');
    await page.goBack();
    await page.locator('.session-title', { hasText: 'Draft one' }).waitFor();
    assert.equal(await box.inputValue(), 'Half a thought');
    await page.getByRole('button', { name: 'Reply', exact: true }).click();
    await page.getByText('Echo: Half a thought').waitFor();
    assert.equal(await box.inputValue(), '');

    // A tap outside the Send sheet closes it. The text is there when it opens again.
    await page.locator('.send-btn').click();
    await page.locator('.send-text textarea').fill('Longer instruction');
    await page.mouse.click(500, 20);
    await page.locator('.send-text textarea').waitFor({ state: 'detached' });
    await page.locator('.send-btn').click();
    assert.equal(await page.locator('.send-text textarea').inputValue(), 'Longer instruction');
  } finally { await context.close(); }
});

test('reading back in a chat is not interrupted by new steps', async (t) => {
  let step, finish;
  ctx.runs.adapters.slow = { label: 'Slow (test)', adapter: {
    start: ({ onEvent }) => {
      step = (text) => onEvent({ type: 'text', text });
      return { cancel() { finish(); }, done: new Promise((resolve) => { finish = () => resolve({ code: 0 }); }) };
    },
  } };
  t.after(() => delete ctx.runs.adapters.slow);
  const s = ctx.store.createSession({ title: 'Long chat', projectId: 'scratch', agent: 'echo' });
  for (let i = 0; i < 6; i += 1) { ctx.runs.submit(s.id, { text: `Message ${i}\n${'line\n'.repeat(12)}` }); await ctx.runs.idle(s.id); }
  s.agent = 'slow';
  ctx.store.saveSession({ ...ctx.store.getSession(s.id), agent: 'slow' });
  ctx.runs.submit(s.id, { text: 'Go' });
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  try {
    await page.goto(`${base}/pair?token=${ctx.auth.token}`);
    await page.goto(`${base}/?view=sketch&session=${s.id}&replies=1`);
    await page.locator('.dot.online').waitFor();
    const thread = page.locator('.thread');
    const fromBottom = () => thread.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    await page.locator('.chip-running').waitFor();
    assert.ok(await fromBottom() < 20, 'opens at the newest turn');
    step('Step one');
    await page.locator('.log').getByText('Step one').waitFor();
    assert.ok(await fromBottom() < 20, 'follows while at the bottom');
    await thread.evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(100);
    step('Step two');
    await page.locator('.log').getByText('Step two').waitFor({ state: 'attached' });
    finish();
    await page.locator('.chip-running').waitFor({ state: 'detached' });
    assert.equal(await thread.evaluate((el) => el.scrollTop), 0, 'stays where the reader was');
  } finally {
    await context.close();
    finish();
    await ctx.runs.idle(s.id);
  }
});

test('deleting the open chat moves to another one, and an approval that did not get through can be answered again', async () => {
  const other = ctx.store.createSession({ title: 'Still here', projectId: 'scratch', agent: 'echo' });
  const gone = ctx.store.createSession({ title: 'Deleted elsewhere', projectId: 'scratch', agent: 'echo' });
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  try {
    await page.goto(`${base}/pair?token=${ctx.auth.token}`);
    await page.goto(`${base}/?view=sketch&session=${gone.id}&replies=1`);
    await page.locator('.session-title', { hasText: 'Deleted elsewhere' }).waitFor();
    await page.locator('.dot.online').waitFor();
    const newest = ctx.store.listSessions().find((s) => s.id !== gone.id);
    const deleted = await fetch(`${base}/api/sessions/${gone.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${ctx.auth.token}` } });
    assert.equal(deleted.status, 204);
    await page.locator('.session-title', { hasText: newest.title }).waitFor();
    assert.ok(page.url().includes(newest.id));

    ctx.runs.submit(other.id, { text: 'Please run it [approval]' });
    const dialog = page.getByRole('alertdialog', { name: 'Permission request' });
    await dialog.waitFor();
    await page.route('**/api/approvals/*', (route) => route.abort());
    await dialog.getByRole('button', { name: 'Allow', exact: true }).click();
    await page.locator('.toast').waitFor();
    await page.unroute('**/api/approvals/*');
    await dialog.getByRole('button', { name: 'Allow', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await ctx.runs.idle(other.id);
    assert.match(ctx.store.getSession(other.id).turns.at(-1).text, /\(approved\)/);
  } finally { await context.close(); }
});

test('a server that is still starting shows a retry message, not the pairing screen', async () => {
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  try {
    await page.route('**/api/auth', (route) => route.abort());
    await page.goto(`${base}/pair?token=${ctx.auth.token}`);
    await page.getByText("Can't load Sketchpad from the PC. Trying again").waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Pair this tablet' }).count(), 0);
    await page.route('**/api/config', (route) => route.fulfill({ status: 500, json: { error: 'busy' } }));
    await page.unroute('**/api/auth');
    await page.getByText('busy').waitFor();
    await page.unroute('**/api/config');
    await page.locator('.topbar').waitFor();
  } finally { await context.close(); }
});

test('a drawing is saved when the tablet sleeps, and is not overwritten when it fails to load', async () => {
  const s = ctx.store.createSession({ title: 'Keep my drawing', projectId: 'scratch', agent: 'echo' });
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  const ready = async () => {
    await page.locator('.excalidraw canvas.interactive').waitFor();
    await page.waitForTimeout(500);
  };
  try {
    await page.goto(`${base}/pair?token=${ctx.auth.token}`);
    await page.goto(`${base}/?view=sketch&session=${s.id}&replies=0`);
    await ready();
    await draw(page, [[350, 300], [420, 360], [480, 280]]);
    await page.waitForTimeout(200); // let the canvas report the stroke
    const saved = page.waitForResponse((r) => r.url().endsWith('/scene') && r.request().method() === 'PUT', { timeout: 1000 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await saved; // well before the usual 1.5 s delay
    const before = ctx.store.getScene(s.id).elements.map((e) => e.id);
    assert.equal(before.length, 1);

    // The PC can be restarting when the chat opens. The canvas must not save over what it never loaded.
    let fail = true;
    await page.route('**/scene', (route) => (fail && route.request().method() === 'GET' ? route.abort() : route.continue()));
    await page.reload();
    await page.getByText("Can't load this drawing").waitFor();
    await page.waitForTimeout(2000);
    assert.deepEqual(ctx.store.getScene(s.id).elements.map((e) => e.id), before, 'still on the PC');
    fail = false;
    await ready();
    await draw(page, [[550, 300], [620, 360]]);
    await page.waitForTimeout(2000);
    const after = ctx.store.getScene(s.id).elements.map((e) => e.id);
    assert.equal(after.length, 2);
    assert.ok(after.includes(before[0]), 'the first stroke came back');

    // A save that fails is tried again without waiting for another stroke.
    let refused = 0;
    await page.route('**/scene', (route) => {
      if (route.request().method() !== 'PUT' || refused) return route.fallback();
      refused += 1;
      return route.abort();
    });
    await draw(page, [[700, 300], [760, 360]]);
    await page.waitForTimeout(4500);
    assert.equal(refused, 1);
    assert.equal(ctx.store.getScene(s.id).elements.length, 3);
  } finally { await context.close(); }
});
