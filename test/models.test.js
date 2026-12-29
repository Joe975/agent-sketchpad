import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createEchoAdapter } from '../server/agents/echo.js';
import { isTap } from '../web/src/model/tap.js';
import { displayPoint, displayDirection } from '../shared/model-frame.js';
import { findGlbs, GLB_DISPLAY } from '../server/models.js';
import { makeGlb } from './helpers/glb.js';

let ctx, base, headers, project, dataDir, lastRun, lastAdapter;
const json = async (url, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(base + url, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

before(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-models-'));
  project = path.join(work, 'parts'); dataDir = path.join(work, 'data');
  fs.mkdirSync(path.join(project, 'models'), { recursive: true });
  fs.writeFileSync(path.join(project, 'models', 'test.stl'), 'solid original\nendsolid original');
  const config = loadConfig({ file: null, overrides: { dataDir, projectRoots: [],
    extraProjects: [{ name: 'parts', dir: project }],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } },
  } });
  const adapter = createEchoAdapter({ delayMs: 20 });
  lastAdapter = adapter;
  const start = adapter.start;
  adapter.start = (input) => { lastRun = input; fs.writeFileSync(path.join(input.outboxDir, 'revised.stl'), 'solid revised\nendsolid revised'); return start(input); };
  ctx = createServer({ config, adapters: { echo: { label: 'Echo', adapter } } });
  await new Promise((resolve) => ctx.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${ctx.server.address().port}`;
  headers = { authorization: `Bearer ${ctx.auth.token}`, 'content-type': 'application/json' };
});
after(async () => { await new Promise((resolve) => ctx.server.close(resolve)); });

const pin = () => ({ id: 'pin-1', partId: 'base', position: [1, 2, 3], normal: [0, 0, 1],
  camera: { position: [150, -120, 90], target: [40, 0, 40] }, comment: 'Move this anchor outward', resolved: false });
const newSession = async (projectId = 'parts') => (await json('/api/sessions', { projectId, agent: 'echo' })).body;
const newExampleSession = () => newSession('scratch');

test('project models list nested STL files and scratch shows the example assembly', async () => {
  const projectList = (await json(`/api/sessions/${(await newSession()).id}/models`)).body;
  assert.ok(projectList.some((m) => m.title === 'test'));
  assert.ok(!projectList.some((m) => m.example), 'the example stays out of real projects');
  const s = await newExampleSession();
  const url = `/api/sessions/${s.id}/models`;
  assert.equal((await fetch(base + url)).status, 401);
  const list = (await json(url)).body;
  assert.ok(list.some((m) => m.id === 'phone-stand' && m.example));
  const model = (await json(`${url}/phone-stand`)).body;
  assert.equal(model.units, 'mm'); assert.equal(model.parts.length, 3);
  assert.ok(fs.existsSync(model.source), 'the example names a real source file');
  const asset = await fetch(`${base}${url}/phone-stand/parts/back`, { headers });
  assert.equal(asset.status, 200); assert.ok((await asset.arrayBuffer()).byteLength > 84);
  assert.equal((await json(`${url}/missing`)).status, 404);
  assert.equal((await fetch(`${base}${url}/phone-stand/parts/not-a-part`, { headers })).status, 404);
});

test('pins survive reloads, validate input, and reject overlapping writes', async () => {
  const s = await newExampleSession(), url = `/api/sessions/${s.id}/models/phone-stand`;
  const model = (await json(url)).body;
  const input = { revision: model.review.revision, modelHash: model.modelHash, pins: [pin()] };
  let result = await json(`${url}/review`, input, 'PUT');
  assert.equal(result.status, 200); assert.equal(result.body.pins[0].comment, pin().comment);
  assert.equal((await json(`${url}/review`, input, 'PUT')).status, 409, 'stale writes rejected');
  assert.deepEqual((await json(url)).body.review.pins[0].position, [1, 2, 3]);
  const saved = result.body;
  for (const change of [{ position: [null, 2, 3] }, { normal: [0, 0, 0] }, { camera: null }, { partId: 'unknown' }]) {
    result = await json(`${url}/review`, { ...saved, pins: [{ ...pin(), ...change }] }, 'PUT');
    assert.equal(result.status, 400);
  }
  const docs = fs.readdirSync(path.join(dataDir, 'scratch', 'reviews', 'sketchpad'));
  assert.ok(docs.includes('phone-stand.json'), 'notes saved in the session project');
});

test('changed model bytes make old pins stale and require deliberate acceptance', async () => {
  const s = await newSession(), root = `/api/sessions/${s.id}/models`;
  const item = (await json(root)).body.find((m) => m.title === 'test');
  const url = `${root}/${item.id}`;
  const original = (await json(url)).body;
  const input = { ...original.review, modelHash: original.modelHash, pins: [{ ...pin(), partId: 'part' }] };
  assert.equal((await json(`${url}/review`, input, 'PUT')).status, 200);
  fs.writeFileSync(path.join(project, 'models', 'test.stl'), 'solid different revision\nendsolid different revision');
  const changed = (await json(url)).body;
  assert.equal(changed.review.stale, true);
  const resave = { ...changed.review, modelHash: changed.modelHash };
  assert.equal((await json(`${url}/review`, resave, 'PUT')).status, 409);
  assert.equal((await json(`${url}/review`, { ...resave, acceptRevision: true }, 'PUT')).status, 200);
});

test('send carries a frozen model review to the agent and discovers returned STLs', async () => {
  const s = await newExampleSession();
  const root = `/api/sessions/${s.id}`;
  assert.equal((await json(root, { reviewModelId: 'phone-stand' }, 'PATCH')).status, 200);
  const sent = await json(`${root}/turns`, { text: 'Fix the anchor', reviewModelId: 'phone-stand' });
  assert.equal(sent.status, 201);
  await ctx.runs.idle(s.id);
  const turns = (await json(root)).body.turns;
  assert.equal(turns[0].modelReview.title, 'Phone stand');
  assert.match(lastRun.prompt, /saved model review at/);
  const snapshot = JSON.parse(fs.readFileSync(ctx.store.filePath(s.id, turns[0].modelReview.snapshotFile)));
  assert.equal(snapshot.pins[0].comment, pin().comment);
  assert.ok(snapshot.parts.every((p) => fs.existsSync(p.file)));
  const doc = (await json(`${root}/models/phone-stand`)).body;
  await json(`${root}/models/phone-stand/review`, { ...doc.review, pins: [] }, 'PUT');
  assert.equal((await json(`${root}/turns`, { text: 'Old capture', reviewModelId: 'phone-stand',
    reviewModelHash: doc.modelHash, reviewRevision: doc.review.revision })).status, 409);
  assert.equal(JSON.parse(fs.readFileSync(ctx.store.filePath(s.id, turns[0].modelReview.snapshotFile))).pins.length, 1);
  assert.equal(turns[1].modelFiles.length, 1);
  assert.ok((await json(`${root}/models`)).body.some((m) => m.title.startsWith('revised')));
  await json(`${root}/turns`, { text: 'Again', reviewModelId: 'phone-stand' });
  await ctx.runs.idle(s.id);
  assert.match((await json(root)).body.turns.at(-1).text, /resumed/);
});

test('touch drags and pinch gestures cannot accidentally create a pin', () => {
  assert.equal(isTap({ dx: 8, dy: 0, pointerType: 'touch' }), true);
  assert.equal(isTap({ dx: 20, dy: 0, pointerType: 'touch' }), false);
  assert.equal(isTap({ dx: 0, dy: 0, pointerType: 'touch', maxPointers: 2 }), false);
});

test('rotated assembly reviews retain CAD pins and send displayed positions, normals and frame metadata', async () => {
  const s = await newExampleSession();
  const models = Object.create(ctx.runs.models);
  const original = models.resolve(s, 'phone-stand');
  const displayTransform = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
  const model = { ...original, id: 'frame-test', displayTransform };
  models.resolve = () => model;
  assert.notEqual(models.digest(model), models.digest(original), 'orientation changes invalidate a previous capture');
  assert.deepEqual(models.describe(s, model).displayTransform, displayTransform);
  const annotation = { ...pin(), position: [75, 0, 60], normal: [0, 1, 0] };
  const saved = models.saveReview(s, model, { revision: 0, modelHash: models.digest(model), pins: [annotation] });
  assert.deepEqual(saved.displayTransform, displayTransform);
  const snapshot = models.snapshot(s, model.id);
  assert.deepEqual(snapshot.pins[0].position, annotation.position);
  assert.deepEqual(snapshot.pins[0].displayPosition, displayPoint(annotation.position, displayTransform));
  assert.deepEqual(snapshot.pins[0].displayNormal, displayDirection(annotation.normal, displayTransform));
  assert.deepEqual(snapshot.pins[0].camera, annotation.camera);
  assert.match(snapshot.coordinateFrame, /CAD frame/);
});

test('GLBs anywhere in a project are listed newest first with metres, Y up and the GLB frame', async () => {
  const deep = path.join(project, 'examples', 'mech', 'attempts');
  for (const [attempt, age] of [['a01', 2000], ['a02', 1000]]) {
    const out = path.join(deep, attempt, 'out');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'mech.glb'), makeGlb());
    const when = new Date(Date.now() - age * 1000);
    fs.utimesSync(path.join(out, 'mech.glb'), when, when);
  }
  fs.mkdirSync(path.join(project, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(project, 'node_modules', 'pkg', 'skip.glb'), makeGlb());
  for (const scratch of ['local-work', 'pytest-run1']) {
    fs.mkdirSync(path.join(project, scratch), { recursive: true });
    fs.writeFileSync(path.join(project, scratch, 'scratch.glb'), makeGlb());
  }
  fs.writeFileSync(path.join(project, 'empty.glb'), '');
  ctx.runs.models.glbCache.clear();
  const s = await newSession(), root = `/api/sessions/${s.id}/models`;
  const glbs = (await json(root)).body.filter((m) => m.description.endsWith('.glb'));
  assert.deepEqual(glbs.map((m) => m.title), ['mech (examples/mech/attempts/a02/out)', 'mech (examples/mech/attempts/a01/out)'],
    'same-named attempts are told apart by folder; node_modules, scratch folders and empty files are skipped');
  const model = (await json(`${root}/${glbs[0].id}`)).body;
  assert.equal(model.format, 'glb'); assert.equal(model.units, 'm'); assert.equal(model.up, 'Y');
  assert.deepEqual(model.displayTransform, GLB_DISPLAY);
  const part = await fetch(`${base}${root}/${glbs[0].id}/parts/part`, { headers });
  assert.equal(part.status, 200);
  assert.equal(Buffer.from(await part.arrayBuffer()).toString('ascii', 0, 4), 'glTF');

  const url = `${root}/${glbs[0].id}`;
  const animated = { ...pin(), partId: 'part', position: [0.25, 0.1, 0], normal: [1, 0, 0], animation: { clip: 'Turn', time: 0.5 } };
  const saved = await json(`${url}/review`, { ...model.review, modelHash: model.modelHash, pins: [animated] }, 'PUT');
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.pins[0].animation, { clip: 'Turn', time: 0.5 });
  assert.match(saved.body.coordinateFrame, /GLB file's own frame: metres, Y up/);
  for (const animation of [{ clip: 'Turn', time: -1 }, { clip: 7, time: 0 }, null]) {
    assert.equal((await json(`${url}/review`, { ...saved.body, pins: [{ ...animated, animation }] }, 'PUT')).status, 400);
  }
  const stl = (await json(root)).body.find((m) => m.title === 'test');
  const stlModel = (await json(`${root}/${stl.id}`)).body;
  assert.equal((await json(`${root}/${stl.id}/review`, { ...stlModel.review, modelHash: stlModel.modelHash,
    pins: [{ ...animated }] }, 'PUT')).status, 400, 'STL pins have no animation pose');
});

test('GLB discovery stops at its entry budget instead of walking a huge tree', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-glb-budget-'));
  for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(dir, `a${String(i).padStart(2, '0')}`));
  fs.mkdirSync(path.join(dir, 'z', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'z', 'deep', 'far.glb'), makeGlb({ animation: false }));
  fs.writeFileSync(path.join(dir, 'near.glb'), makeGlb({ animation: false }));
  assert.deepEqual(findGlbs(dir).map((f) => path.basename(f)).sort(), ['far.glb', 'near.glb']);
  assert.deepEqual(findGlbs(dir, { budget: 32 }).map((f) => path.basename(f)), ['near.glb'], 'shallow files are found first');
});

test('an agent can return a GLB and it opens from the reply', async () => {
  const s = await newSession();
  const start = lastAdapter.start;
  lastAdapter.start = (input) => { fs.writeFileSync(path.join(input.outboxDir, 'rigged.glb'), makeGlb()); return start(input); };
  try {
    await json(`/api/sessions/${s.id}/turns`, { text: 'Make it animated' });
    await ctx.runs.idle(s.id);
  } finally { lastAdapter.start = start; }
  const turn = (await json(`/api/sessions/${s.id}`)).body.turns.at(-1);
  assert.equal(turn.modelFiles.filter((name) => name.endsWith('.glb')).length, 1);
  assert.match(lastRun.prompt, /save a GLB instead \(metres, Y up, front along -Z\)/);
  const listed = (await json(`/api/sessions/${s.id}/models`)).body.find((m) => m.description.endsWith(turn.modelFiles.find((n) => n.endsWith('.glb'))));
  assert.ok(listed, 'the returned GLB is in the session model list');
});
