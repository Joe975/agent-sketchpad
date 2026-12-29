import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { findProject } from './projects.js';
import { HttpError } from './runs.js';
import { ROOT } from './config.js';
import { displayPoint, displayDirection } from '../shared/model-frame.js';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const ignored = new Set(['node_modules', 'vendor', 'build', 'archive', '__pycache__']);
const MAX_BYTES = 50 * 1024 * 1024;
const COORDINATE_FRAME = 'Pin position and normal are in the CAD frame. Display fields and camera are in the displayed frame; displayTransform maps CAD to display.';
const GLB_FRAME = 'Pin position and normal are in the GLB file\'s own frame: metres, Y up, front along -Z. A pin with an animation field was placed on the pose at that clip and time. Camera is in the displayed frame (Z up); displayTransform maps GLB to display.';
// Shows a Y-up GLB in the Z-up viewer with its front (-Z) facing the front view: x' = -x, y' = z, z' = y.
export const GLB_DISPLAY = [-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
// GLBs (generated models, game assets) can sit anywhere in a repo, often in gitignored output folders.
// Scratch and test folders are skipped: they can hold thousands of throwaway GLBs.
const GLB_SKIP = new Set([...ignored, 'reviews', 'local-work', 'tmp', 'temp', 'cache', 'logs']);
export const skipScratchDir = (name) => GLB_SKIP.has(name.toLowerCase()) || /pytest/i.test(name);
const GLB_ENTRY_BUDGET = 40000;
const GLB_CACHE_MS = 10000;

export function contained(file, root) {
  const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function stls(root, result = [], depth = 0) {
  if (!fs.existsSync(root) || depth > 6 || result.length >= 1000) return result;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const file = path.join(root, entry.name);
    if (entry.isDirectory() && !ignored.has(entry.name)) stls(file, result, depth + 1);
    if (entry.isFile() && /\.stl$/i.test(entry.name) && fs.statSync(file).size <= MAX_BYTES) result.push(file);
    if (result.length >= 1000) break;
  }
  return result;
}

/** GLB files in a project, newest first. Under 100 bytes can't hold a mesh (failed exports leave empty files). */
export function findGlbs(root, options = {}) {
  return findFiles(root, { match: /\.glb$/i, minBytes: 100, maxBytes: MAX_BYTES, ...options });
}

/**
 * Files whose names match, newest first. Walks breadth first with an entry budget so huge
 * folders can't stall the server, and skips scratch folders.
 */
export function findFiles(root, { match, minBytes = 0, maxBytes = Infinity, budget = GLB_ENTRY_BUDGET, maxDepth = 8, limit = 500 } = {}) {
  const found = [];
  let queue = [[root, 0]], seen = 0;
  while (queue.length && seen < budget) {
    const next = [];
    for (const [dir, depth] of queue) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (++seen > budget) break;
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (depth < maxDepth && !skipScratchDir(entry.name)) next.push([file, depth + 1]); continue; }
        if (!entry.isFile() || !match.test(entry.name)) continue;
        try {
          const stat = fs.statSync(file);
          if (stat.size >= minBytes && stat.size <= maxBytes) found.push({ file, mtime: stat.mtimeMs });
        } catch { /* removed while scanning */ }
      }
    }
    queue = next;
  }
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, limit).map((f) => f.file);
}

function vector(value, length = 3) {
  return Array.isArray(value) && value.length === length && value.every((n) => Number.isFinite(n) && Math.abs(n) < 1e9);
}

function cleanReview(input, model) {
  if (!Array.isArray(input.pins) || input.pins.length > 200) throw new HttpError(400, 'Use at most 200 pins');
  const ids = new Set();
  return input.pins.map((pin) => {
    if (typeof pin.id !== 'string' || !/^[\w-]{1,80}$/.test(pin.id) || ids.has(pin.id)) throw new HttpError(400, 'Invalid pin id');
    ids.add(pin.id);
    if (!vector(pin.position) || !vector(pin.normal) || Math.hypot(...pin.normal) < 0.01) throw new HttpError(400, 'Invalid pin position or normal');
    if (!pin.camera || !vector(pin.camera.position) || !vector(pin.camera.target)) throw new HttpError(400, 'Invalid pin camera');
    if (typeof pin.comment !== 'string' || pin.comment.length > 4000) throw new HttpError(400, 'Comment must be at most 4000 characters');
    const result = { id: pin.id, partId: String(pin.partId), position: pin.position, normal: pin.normal,
      camera: { position: pin.camera.position, target: pin.camera.target }, comment: pin.comment, resolved: Boolean(pin.resolved) };
    if (pin.animation !== undefined) {
      const { clip, time } = pin.animation ?? {};
      if (model.format !== 'glb' || typeof clip !== 'string' || clip.length > 200 || !Number.isFinite(time) || time < 0 || time > 1e5) throw new HttpError(400, 'Invalid pin animation pose');
      result.animation = { clip, time };
    }
    return result;
  });
}

export class Models {
  constructor(config, store) {
    this.config = config;
    this.store = store;
    this.hashCache = new Map();
    this.glbCache = new Map();
  }

  projectGlbs(dir) {
    const cached = this.glbCache.get(dir);
    if (cached && Date.now() - cached.at < GLB_CACHE_MS) return cached.files;
    const files = findGlbs(dir);
    this.glbCache.set(dir, { at: Date.now(), files });
    return files;
  }

  examples() {
    const dir = path.join(ROOT, 'examples');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).flatMap((name) => {
      const file = path.join(dir, name, 'model.json');
      if (!fs.existsSync(file)) return [];
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!findProject(this.config, manifest.projectId)) return [];
      return [{ ...manifest, directory: path.dirname(file), example: true }];
    }).sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)));
  }

  list(session) {
    const project = findProject(this.config, session.projectId);
    if (!project) throw new HttpError(404, 'Project no longer exists');
    const models = this.examples().filter((m) => m.projectId === project.id).map((m) => ({
      // A bundled example names its source relative to its own folder.
      ...m, source: path.resolve(m.directory, m.source),
      parts: m.parts.map((p) => ({ ...p, file: path.join(m.directory, p.file) })),
    }));
    const files = [];
    for (const folder of ['models', 'components/stl']) stls(path.join(project.dir, folder), files);
    const projects = path.join(project.dir, 'projects');
    if (fs.existsSync(projects)) {
      for (const entry of fs.readdirSync(projects, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) stls(path.join(projects, entry.name, 'models'), files);
      }
    }
    stls(this.store.filesDir(session.id), files);
    // Session files first, so a GLB an agent just returned is never pushed out by the project's limit.
    files.push(...findGlbs(this.store.filesDir(session.id), { maxDepth: 0 }), ...this.projectGlbs(project.dir));
    const found = [], seenFiles = new Set();
    for (const file of files) {
      const key = path.resolve(file).toLowerCase();
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      if (!contained(file, project.dir) && !contained(file, this.store.filesDir(session.id))) continue;
      const relative = path.relative(project.dir, file).replaceAll('\\', '/');
      const glb = /\.glb$/i.test(file);
      found.push({ id: hash(file).slice(0, 24), title: path.basename(file, path.extname(file)).replaceAll('_', ' '),
        description: relative, source: file, format: glb ? 'glb' : 'stl', units: glb ? 'm' : 'mm', up: glb ? 'Y' : 'Z',
        ...(glb ? { displayTransform: GLB_DISPLAY, coordinateFrame: GLB_FRAME } : {}),
        parts: [{ id: 'part', name: path.basename(file), file, color: '#3b9189' }] });
    }
    // Generated models often share one file name; tell them apart by folder.
    const counts = new Map();
    for (const m of found) counts.set(m.title, (counts.get(m.title) ?? 0) + 1);
    for (const m of found) if (counts.get(m.title) > 1) m.title = `${m.title} (${path.dirname(m.description)})`;
    return [...models, ...found];
  }

  publicList(session) {
    return this.list(session).map(({ id, title, description, example }) => ({ id, title, description, example: Boolean(example) }));
  }

  resolve(session, id) {
    const model = this.list(session).find((m) => m.id === id);
    if (!model) throw new HttpError(404, 'Model is unavailable. Refresh the model list.');
    return model;
  }

  digest(model) {
    const hashes = model.parts.map((part) => {
      const stat = fs.statSync(part.file);
      const key = `${stat.mtimeMs}:${stat.size}`;
      let entry = this.hashCache.get(part.file);
      if (entry?.key !== key) {
        entry = { key, hash: hash(fs.readFileSync(part.file)) };
        this.hashCache.set(part.file, entry);
      }
      return `${part.id}:${entry.hash}`;
    });
    if (model.displayTransform) hashes.push(JSON.stringify(model.displayTransform));
    return hash(hashes.join('\n'));
  }

  reviewPath(session, model) {
    const project = findProject(this.config, session.projectId);
    return path.join(project.dir, 'reviews', 'sketchpad', `${model.id}.json`);
  }

  review(session, model) {
    const file = this.reviewPath(session, model);
    const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { revision: 0, pins: [], modelHash: this.digest(model) };
    return { ...doc, stale: doc.modelHash !== this.digest(model) };
  }

  describe(session, model) {
    return { id: model.id, title: model.title, description: model.description, units: model.units,
      up: model.up, format: model.format ?? 'stl', modelHash: this.digest(model), source: model.source,
      displayTransform: model.displayTransform ?? null,
      parts: model.parts.map(({ id, name, color }) => ({ id, name, color })),
      review: this.review(session, model) };
  }

  saveReview(session, model, input) {
    const pins = cleanReview(input, model);
    if (pins.some((p) => !model.parts.some((part) => part.id === p.partId))) throw new HttpError(400, 'Pin refers to an unknown part');
    const current = this.review(session, model);
    if (input.revision !== current.revision) throw new HttpError(409, 'These notes changed elsewhere. Reload notes before saving.');
    if (input.modelHash !== this.digest(model)) throw new HttpError(409, 'The model changed. Reload it before saving new notes.');
    if (current.stale && !input.acceptRevision) throw new HttpError(409, 'Review the pins on the changed model, then accept this revision.');
    const doc = { model: model.id, title: model.title, source: model.source, format: model.format ?? 'stl', units: model.units, up: model.up,
      modelHash: input.modelHash,
      displayTransform: model.displayTransform ?? null,
      coordinateFrame: model.coordinateFrame ?? COORDINATE_FRAME,
      revision: current.revision + 1, pins, updatedAt: new Date().toISOString() };
    const file = this.reviewPath(session, model);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
    fs.renameSync(tmp, file);
    return { ...doc, stale: false };
  }

  snapshot(session, id) {
    const model = this.resolve(session, id);
    const review = this.review(session, model);
    return { model: model.id, projectId: session.projectId, title: model.title, source: model.source, format: model.format ?? 'stl', units: model.units, up: model.up,
      modelHash: this.digest(model), reviewRevision: review.revision, stale: review.stale,
      displayTransform: model.displayTransform ?? null,
      coordinateFrame: model.coordinateFrame ?? COORDINATE_FRAME,
      parts: model.parts.map(({ id, name, file }) => ({ id, name, file })),
      reviewFile: this.reviewPath(session, model), pins: review.pins.map((pin) => ({
        ...pin, displayPosition: displayPoint(pin.position, model.displayTransform), displayNormal: displayDirection(pin.normal, model.displayTransform),
      })) };
  }
}
