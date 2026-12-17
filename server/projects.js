import fs from 'node:fs';
import path from 'node:path';
import { scratchDir } from './config.js';

/**
 * Projects an agent can work in: git repos directly under each project root,
 * extra folders from config, and a scratch folder in the data dir.
 * Sorted by most recent git activity so the usual suspects come first.
 */
export function listProjects(config) {
  const out = [];
  const seen = new Set();
  const ids = new Set(['scratch']);
  const add = (name, dir, mtime = 0) => {
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    // Two roots can hold repos with the same folder name; the later one is labelled with its parent folder.
    let id = name;
    if (ids.has(id.toLowerCase())) id = `${name} (${path.basename(path.dirname(path.resolve(dir)))})`;
    for (let n = 2; ids.has(id.toLowerCase()); n++) id = `${name} (${n})`;
    ids.add(id.toLowerCase());
    out.push({ id, name: id, dir: path.resolve(dir), mtime });
  };

  const scratch = scratchDir(config);
  fs.mkdirSync(scratch, { recursive: true });

  for (const root of config.projectRoots ?? []) {
    let names = [];
    try {
      names = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of names) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const git = path.join(root, d.name, '.git');
      try {
        const st = fs.statSync(git);
        const head = path.join(git, 'logs', 'HEAD');
        const mtime = fs.existsSync(head) ? fs.statSync(head).mtimeMs : st.mtimeMs;
        add(d.name, path.join(root, d.name), mtime);
      } catch {
        // not a git repo
      }
    }
  }
  for (const p of config.extraProjects ?? []) add(p.name, p.dir, Date.now());
  out.sort((a, b) => b.mtime - a.mtime);
  return [{ id: 'scratch', name: 'scratch (no repo)', dir: scratch, mtime: 0 }, ...out.filter((p) => p.id !== 'scratch')];
}

export function findProject(config, id) {
  return listProjects(config).find((p) => p.id === id) ?? null;
}
