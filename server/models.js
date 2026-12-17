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

function contained(file, root) {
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

function vector(value, length = 3) {
  return Array.isArray(value) && value.length === length && value.every((n) => Number.isFinite(n) && Math.abs(n) < 1e9);
}

function cleanReview(input) {
  if (!Array.isArray(input.pins) || input.pins.length > 200) throw new HttpError(400, 'Use at most 200 pins');
  const ids = new Set();
  return input.pins.map((pin) => {
    if (typeof pin.id !== 'string' || !/^[\w-]{1,80}$/.test(pin.id) || ids.has(pin.id)) throw new HttpError(400, 'Invalid pin id');
    ids.add(pin.id);
    if (!vector(pin.position) || !vector(pin.normal) || Math.hypot(...pin.normal) < 0.01) throw new HttpError(400, 'Invalid pin position or normal');
    if (!pin.camera || !vector(pin.camera.position) || !vector(pin.camera.target)) throw new HttpError(400, 'Invalid pin camera');
    if (typeof pin.comment !== 'string' || pin.comment.length > 4000) throw new HttpError(400, 'Comment must be at most 4000 characters');
    return { id: pin.id, partId: String(pin.partId), position: pin.position, normal: pin.normal,
      camera: { position: pin.camera.position, target: pin.camera.target }, comment: pin.comment, resolved: Boolean(pin.resolved) };
  });
}

export class Models {
  constructor(config, store) {
    this.config = config;
    this.store = store;
    this.hashCache = new Map();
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
    for (const file of files) {
      if (!contained(file, project.dir) && !contained(file, this.store.filesDir(session.id))) continue;
      const relative = path.relative(project.dir, file).replaceAll('\\', '/');
      models.push({ id: hash(file).slice(0, 24), title: path.basename(file, '.stl').replaceAll('_', ' '),
        description: relative, source: file, units: 'mm', up: 'Z',
        parts: [{ id: 'part', name: path.basename(file), file, color: '#3b9189' }] });
    }
    return models;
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
      up: model.up, modelHash: this.digest(model), source: model.source,
      displayTransform: model.displayTransform ?? null,
      parts: model.parts.map(({ id, name, color }) => ({ id, name, color })),
      review: this.review(session, model) };
  }

  saveReview(session, model, input) {
    const pins = cleanReview(input);
    if (pins.some((p) => !model.parts.some((part) => part.id === p.partId))) throw new HttpError(400, 'Pin refers to an unknown part');
    const current = this.review(session, model);
    if (input.revision !== current.revision) throw new HttpError(409, 'These notes changed elsewhere. Reload notes before saving.');
    if (input.modelHash !== this.digest(model)) throw new HttpError(409, 'The model changed. Reload it before saving new notes.');
    if (current.stale && !input.acceptRevision) throw new HttpError(409, 'Review the pins on the changed model, then accept this revision.');
    const doc = { model: model.id, title: model.title, source: model.source, units: model.units, up: model.up,
      modelHash: input.modelHash,
      displayTransform: model.displayTransform ?? null,
      coordinateFrame: COORDINATE_FRAME,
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
    return { model: model.id, projectId: session.projectId, title: model.title, source: model.source, units: model.units, up: model.up,
      modelHash: this.digest(model), reviewRevision: review.revision, stale: review.stale,
      displayTransform: model.displayTransform ?? null,
      coordinateFrame: COORDINATE_FRAME,
      parts: model.parts.map(({ id, name, file }) => ({ id, name, file })),
      reviewFile: this.reviewPath(session, model), pins: review.pins.map((pin) => ({
        ...pin, displayPosition: displayPoint(pin.position, model.displayTransform), displayNormal: displayDirection(pin.normal, model.displayTransform),
      })) };
  }
}
