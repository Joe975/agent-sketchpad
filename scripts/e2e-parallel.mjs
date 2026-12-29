// Runs the browser tests in parallel parts: node scripts/e2e-parallel.mjs [parts=4]
// Each part has its own server, data folder and browser. Needs `npm run build` first.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const parts = Number(process.argv[2] ?? 4);
const root = path.resolve(import.meta.dirname, '..');
const file = path.join(root, 'e2e', 'app.test.js');
const names = [...fs.readFileSync(file, 'utf8').matchAll(/^test\((['"`])(.*?)\1, /gm)].map((m) => m[2].replaceAll("\\'", "'"));
const exact = (name) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

const results = await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((resolve) => {
  const pattern = names.filter((_name, i) => i % parts === part).map(exact).join('|');
  const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=120000', `--test-name-pattern=${pattern}`, file], { cwd: root, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', () => resolve(out));
})));

const count = (out, what) => Number(new RegExp(`^# ${what} (\\d+)`, 'm').exec(out)?.[1] ?? 0);
const passed = results.reduce((sum, out) => sum + count(out, 'pass'), 0);
for (const out of results) {
  for (const failure of out.split(/^(?=# Subtest: )/m).filter((block) => /^not ok/m.test(block))) console.log(failure.slice(0, 3000));
}
console.log(`${passed} of ${names.length} browser tests passed, in ${parts} parts`);
process.exit(passed === names.length ? 0 : 1);
