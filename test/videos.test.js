import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createEchoAdapter } from '../server/agents/echo.js';
import { fitRect, formatTime, notesAt, sortNotes } from '../shared/video-files.js';

const CLIP = fs.readFileSync(new URL('./fixtures/clip.webm', import.meta.url));
// Smallest JPEG header the server accepts; the content isn't decoded.
const JPEG = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]).toString('base64')}`;

let ctx, base, headers, project, lastRun, adapter;
const json = async (url, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(base + url, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const newSession = async () => (await json('/api/sessions', { projectId: 'footage', agent: 'echo' })).body;

before(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-videos-'));
  project = path.join(work, 'footage');
  fs.mkdirSync(path.join(project, 'captures', 'day1'), { recursive: true });
  fs.mkdirSync(path.join(project, 'node_modules', 'pkg'), { recursive: true });
  fs.mkdirSync(path.join(project, 'local-work'), { recursive: true });
  fs.writeFileSync(path.join(project, 'captures', 'day1', 'walk_cycle.webm'), CLIP);
  fs.writeFileSync(path.join(project, 'intro.mp4'), CLIP);
  fs.writeFileSync(path.join(project, 'node_modules', 'pkg', 'demo.mp4'), CLIP);
  fs.writeFileSync(path.join(project, 'local-work', 'scratch.mp4'), CLIP);
  fs.writeFileSync(path.join(project, 'notes.txt'), 'not a video');
  const config = loadConfig({ file: null, overrides: { dataDir: path.join(work, 'data'), projectRoots: [],
    extraProjects: [{ name: 'footage', dir: project }],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } },
  } });
  adapter = createEchoAdapter({ delayMs: 20 });
  const start = adapter.start;
  adapter.start = (input) => { lastRun = input; return start(input); };
  ctx = createServer({ config, adapters: { echo: { label: 'Echo', adapter } } });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
  headers = { authorization: `Bearer ${ctx.auth.token}`, 'content-type': 'application/json' };
});
after(async () => { await new Promise((resolve) => ctx.server.close(resolve)); });

const walkCycle = async (s) => (await json(`/api/sessions/${s.id}/videos`)).body.find((v) => v.description === 'captures/day1/walk_cycle.webm');

test('project videos are listed, skipping dependency and scratch folders', async () => {
  const s = await newSession();
  const url = `/api/sessions/${s.id}/videos`;
  assert.equal((await fetch(base + url)).status, 401);
  const list = (await json(url)).body;
  assert.deepEqual(list.map((v) => v.description).sort(), ['captures/day1/walk_cycle.webm', 'intro.mp4']);
  assert.equal(list.find((v) => v.description === 'captures/day1/walk_cycle.webm').title, 'walk cycle');
  assert.equal((await json(`${url}/missing`)).status, 404);
});

test('the video file streams with byte ranges so the player can seek', async () => {
  const s = await newSession();
  const video = await walkCycle(s);
  const url = `${base}/api/sessions/${s.id}/videos/${video.id}/file`;
  const whole = await fetch(url, { headers });
  assert.equal(whole.status, 200);
  assert.match(whole.headers.get('content-type'), /video\/webm/);
  assert.equal((await whole.arrayBuffer()).byteLength, CLIP.length);
  const part = await fetch(url, { headers: { ...headers, range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 100-199/${CLIP.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), CLIP.subarray(100, 200));
});

test('notes keep times, ranges and frame points, validate input and reject overlapping writes', async () => {
  const s = await newSession();
  const video = await walkCycle(s);
  const url = `/api/sessions/${s.id}/videos/${video.id}`;
  const doc = (await json(url)).body;
  assert.equal(doc.review.revision, 0);
  const notes = [
    { id: 'n1', start: 1.2, x: 0.25, y: 0.75, comment: 'Foot slides here', resolved: false },
    { id: 'n2', start: 0.5, end: 2.5, comment: 'This whole bit is too slow', resolved: false },
  ];
  const saved = await json(`${url}/review`, { revision: 0, duration: 3, notes }, 'PUT');
  assert.equal(saved.status, 200);
  assert.equal(saved.body.revision, 1);
  const reloaded = (await json(url)).body.review;
  assert.deepEqual(reloaded.notes.map(({ hasStill, ...n }) => n), notes);
  assert.equal(reloaded.duration, 3);
  assert.equal(reloaded.stale, false);
  assert.ok(fs.existsSync(path.join(project, 'reviews', 'sketchpad', `video-${video.id}.json`)));

  const bad = async (note) => (await json(`${url}/review`, { revision: 1, notes: [{ id: 'x', start: 1, comment: '', ...note }] }, 'PUT')).status;
  assert.equal(await bad({ end: 1 }), 400, 'a range must end after it starts');
  assert.equal(await bad({ start: -1 }), 400);
  assert.equal(await bad({ x: 1.5, y: 0.5 }), 400, 'points are fractions of the frame');
  assert.equal(await bad({ id: '../evil' }), 400);
  assert.equal(await bad({ comment: 'x'.repeat(4001) }), 400);
  assert.equal((await json(`${url}/review`, { revision: 0, notes: [] }, 'PUT')).status, 409, 'an old revision cannot overwrite newer notes');
});

test('a still is saved per note and removed with its note', async () => {
  const s = await newSession();
  const video = await walkCycle(s);
  const url = `/api/sessions/${s.id}/videos/${video.id}`;
  const revision = (await json(url)).body.review.revision;
  await json(`${url}/review`, { revision, notes: [{ id: 'still-note', start: 0.4, comment: 'Look', resolved: false }] }, 'PUT');
  assert.equal((await json(`${url}/stills/still-note`, { image: 'data:image/png;base64,iVBORw0KGgo=' }, 'PUT')).status, 400);
  assert.equal((await json(`${url}/stills/still-note`, { image: JPEG }, 'PUT')).status, 200);
  const review = (await json(url)).body.review;
  assert.equal(review.notes[0].hasStill, true);
  const still = await fetch(`${base}${url}/stills/still-note`, { headers });
  assert.equal(still.status, 200);
  assert.match(still.headers.get('content-type'), /image\/jpeg/);
  await json(`${url}/review`, { revision: review.revision, notes: [] }, 'PUT');
  assert.equal((await fetch(`${base}${url}/stills/still-note`, { headers })).status, 404);
});

test('a replaced video file marks old notes stale', async () => {
  const s = await newSession();
  const file = path.join(project, 'intro.mp4');
  const video = (await json(`/api/sessions/${s.id}/videos`)).body.find((v) => v.description === 'intro.mp4');
  const url = `/api/sessions/${s.id}/videos/${video.id}`;
  await json(`${url}/review`, { revision: 0, notes: [{ id: 'a', start: 1, comment: 'Cut here', resolved: false }] }, 'PUT');
  fs.appendFileSync(file, Buffer.from('re-rendered'));
  const review = (await json(url)).body.review;
  assert.equal(review.stale, true);
  const saved = await json(`${url}/review`, { revision: review.revision, notes: review.notes }, 'PUT');
  assert.equal(saved.body.stale, false, 'saving again records the new file');
});

test('a clip uploaded from the tablet is saved to the chat and listed', async () => {
  const s = await newSession();
  const upload = (name, body = CLIP) => fetch(`${base}/api/sessions/${s.id}/videos?name=${encodeURIComponent(name)}`,
    { method: 'POST', headers: { authorization: headers.authorization, 'content-type': 'video/webm' }, body });
  assert.equal((await upload('evil.exe')).status, 400);
  assert.equal((await upload('empty.webm', Buffer.alloc(0))).status, 400);
  const res = await upload('Phone clip 2.webm');
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.match(created.description, /^Chat files\/Phone_clip_2-[a-z0-9-]+\.webm$/);
  const list = (await json(`/api/sessions/${s.id}/videos`)).body;
  assert.equal(list[0].id, created.id, 'chat clips list first');
  const file = await fetch(`${base}/api/sessions/${s.id}/videos/${created.id}/file`, { headers });
  assert.equal((await file.arrayBuffer()).byteLength, CLIP.length);
  const other = await newSession();
  assert.equal((await json(`/api/sessions/${other.id}/videos/${created.id}`)).status, 404, 'uploads belong to their chat');
});

test('send gives the agent frozen notes with stills, and a returned clip opens from the reply', async () => {
  const s = await newSession();
  const root = `/api/sessions/${s.id}`;
  const video = await walkCycle(s);
  assert.equal((await json(root, { reviewVideoId: video.id }, 'PATCH')).body.reviewVideoId, video.id);
  assert.equal((await json(root, { reviewVideoId: 'nope' }, 'PATCH')).status, 404);
  const url = `${root}/videos/${video.id}`;
  const revision = (await json(url)).body.review.revision;
  const saved = (await json(`${url}/review`, { revision, duration: 3, notes: [
    { id: 'p1', start: 1.5, x: 0.5, y: 0.5, comment: 'Arm clips the body', resolved: false },
    { id: 'r1', start: 0.2, end: 1, comment: 'Too slow', resolved: false },
  ] }, 'PUT')).body;
  await json(`${url}/stills/p1`, { image: JPEG }, 'PUT');

  const start = adapter.start;
  adapter.start = (input) => { fs.writeFileSync(path.join(input.outboxDir, 'fixed take.mp4'), CLIP); return start(input); };
  try {
    const sent = await json(`${root}/turns`, { text: 'Fix these', reviewVideoId: video.id, reviewVideoRevision: saved.revision, reviewVideoTime: 1.5 });
    assert.equal(sent.status, 201);
    await ctx.runs.idle(s.id);
  } finally { adapter.start = start; }
  const turns = (await json(root)).body.turns;
  const user = turns.at(-2), reply = turns.at(-1);
  assert.equal(user.videoReview.title, 'walk cycle');
  assert.equal(user.videoReview.notes, 2);
  assert.match(lastRun.prompt, /The user is reviewing a video\. Read their notes at .*video-review-/);
  assert.match(lastRun.prompt, /To return a video clip, save an MP4/);
  const snapshot = JSON.parse(fs.readFileSync(ctx.store.filePath(s.id, user.videoReview.snapshotFile)));
  assert.equal(snapshot.source, path.join(project, 'captures', 'day1', 'walk_cycle.webm'));
  assert.equal(snapshot.currentTime, 1.5);
  assert.equal(snapshot.duration, 3);
  const point = snapshot.notes.find((n) => n.id === 'p1');
  assert.ok(fs.existsSync(point.still), 'the still path is absolute and exists');
  assert.equal(snapshot.notes.find((n) => n.id === 'r1').end, 1);
  assert.equal(snapshot.notes.find((n) => n.id === 'r1').still, undefined);

  assert.equal(reply.videoFiles.length, 1);
  assert.match(reply.videoFiles[0], /^fixed_take-.*\.mp4$/);
  assert.ok((await json(`${root}/videos`)).body.some((v) => v.description === `Chat files/${reply.videoFiles[0]}`));

  // Notes changed after the capture: the send is refused rather than sending different notes.
  await json(`${url}/review`, { revision: saved.revision, notes: [] }, 'PUT');
  assert.equal((await json(`${root}/turns`, { text: 'Old capture', reviewVideoId: video.id, reviewVideoRevision: saved.revision })).status, 409);
  // Changing project clears the chosen video.
  assert.equal((await json(root, { projectId: 'footage' }, 'PATCH')).body.reviewVideoId, undefined);
});

test('times format as minutes and seconds, and notes show while their time is on screen', () => {
  assert.equal(formatTime(0), '0:00.00');
  assert.equal(formatTime(65.4), '1:05.40');
  assert.equal(formatTime(-1), '0:00.00');
  const notes = [{ id: 'p', start: 2 }, { id: 'r', start: 1, end: 4 }];
  assert.deepEqual(notesAt(notes, 0.5).map((n) => n.id), []);
  assert.deepEqual(notesAt(notes, 2.2).map((n) => n.id), ['p', 'r']);
  assert.deepEqual(notesAt(notes, 3).map((n) => n.id), ['r']);
});

test('taps map to the picture inside its letterbox, and notes number in time order', () => {
  // A 16:9 clip in a square box sits in a band across the middle.
  assert.deepEqual(fitRect(400, 400, 1920, 1080), { left: 0, top: 87.5, width: 400, height: 225 });
  // A tall phone clip in a wide box sits in a column.
  assert.deepEqual(fitRect(1000, 500, 1080, 1920), { left: 359.375, top: 0, width: 281.25, height: 500 });
  assert.deepEqual(fitRect(300, 200, 0, 0), { left: 0, top: 0, width: 300, height: 200 }, 'before metadata loads');
  assert.deepEqual(sortNotes([{ id: 'b', start: 2 }, { id: 'a', start: 0.5, end: 3 }, { id: 'c', start: 0.5 }]).map((n) => n.id), ['c', 'a', 'b']);
});
