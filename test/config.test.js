import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { ROOT, loadConfig, parseConfig, scratchDir } from '../server/config.js';
import { listenProblem, startupWarnings } from '../server/startup.js';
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

test('a config saved by a Windows tool loads, and a broken one says which file and how to fix it', () => {
  assert.deepEqual(parseConfig('\uFEFF{"port": 9000}', 'sketchpad.config.json'), { port: 9000 });
  assert.throws(() => parseConfig(String.raw`{"projectRoots": ["C:\Users\sam\code"]}`, 'sketchpad.config.json'),
    /sketchpad\.config\.json is not valid JSON.*forward slashes/);
  assert.throws(() => parseConfig('{"port": 9000,}', 'sketchpad.config.json'), (error) => !/slashes/.test(error.message));
});

test('startup names a missing web build, folders and agent CLIs, and stays quiet when all is well', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-startup-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const missing = path.join(work, 'nope');
  const agents = {
    claude: { enabled: true, label: 'Claude Code', command: 'claude' },
    codex: { enabled: true, label: 'Codex', command: 'codex' },
    antigravity: { enabled: false, command: 'agy' },
  };
  const found = (command) => command === 'claude';
  const warnings = startupWarnings({ projectRoots: [work, missing], extraProjects: [{ name: 'cad', dir: missing }], agents }, { webDist: missing, found });
  assert.equal(warnings.length, 4);
  assert.match(warnings[0], /npm run build/);
  assert.ok(warnings[1].endsWith(missing));
  assert.match(warnings[2], /"cad"/);
  assert.match(warnings[3], /^Codex is turned on.*agents\.codex\.enabled/);
  fs.writeFileSync(path.join(work, 'index.html'), '');
  assert.deepEqual(startupWarnings({ projectRoots: [work], agents: { claude: agents.claude } }, { webDist: work, found }), []);
  assert.match(listenProblem({ code: 'EADDRINUSE' }, { port: 8830, host: '0.0.0.0' }), /8830 is already in use/);
});
