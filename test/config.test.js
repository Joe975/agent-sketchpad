import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { ROOT, loadConfig, scratchDir } from '../server/config.js';
import { listProjects, findProject } from '../server/projects.js';
import fs from 'node:fs';

test('scratch never sits inside this repo, where agents would read its instructions and git', () => {
  const outside = path.join(os.tmpdir(), 'sp-outside-scratch');
  const defaults = loadConfig({ file: null });
  assert.equal(scratchDir(defaults, { outside }), outside, 'the default data/ is in the repo, so scratch moves out');
  const rel = path.relative(ROOT, scratchDir(defaults));
  assert.ok(rel.startsWith('..') || path.isAbsolute(rel));
  const dataDir = path.join(os.tmpdir(), 'sp-data');
  assert.equal(scratchDir({ dataDir }), path.join(dataDir, 'scratch'), 'data outside the repo keeps scratch beside it');
  assert.equal(scratchDir({ dataDir, scratchDir: 'D:/work/scratch' }), path.resolve('D:/work/scratch'));
  const project = listProjects({ dataDir: path.join(os.tmpdir(), `sp-cfg-${process.pid}`) })[0];
  assert.equal(project.id, 'scratch');
  assert.ok(project.dir.endsWith('scratch'));
});

test('repos with the same folder name in two roots both get a reachable project id', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-roots-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  for (const root of ['work', 'personal']) fs.mkdirSync(path.join(work, root, 'app', '.git'), { recursive: true });
  const config = { dataDir: path.join(work, 'data'), projectRoots: [path.join(work, 'work'), path.join(work, 'personal')] };
  const ids = listProjects(config).map((p) => p.id).sort();
  assert.deepEqual(ids, ['app', 'app (personal)', 'scratch']);
  assert.equal(findProject(config, 'app (personal)').dir, path.join(work, 'personal', 'app'));
});
