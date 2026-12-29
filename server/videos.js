import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { findProject } from './projects.js';
import { HttpError } from './runs.js';
import { findFiles, contained } from './models.js';
import { newId } from './ids.js';
import { streamToFile } from './uploads.js';
import { VIDEO_PATTERN } from '../shared/video-files.js';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const CACHE_MS = 10000;
const MAX_NOTES = 500;
const MAX_STILL_BYTES = 5 * 1024 * 1024;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const NOTE_FRAME = 'Times are seconds from the start of the video. A note with "end" covers that range; without it, the frame at "start". x and y mark a point on the frame, from 0 to 1, measured from the top left. "still" is a JPEG of the frame at "start", captured when the note was placed.';

const isTime = (n) => Number.isFinite(n) && n >= 0 && n < 1e7;
const isUnit = (n) => Number.isFinite(n) && n >= 0 && n <= 1;

function cleanNotes(input) {
  if (!Array.isArray(input.notes) || input.notes.length > MAX_NOTES) throw new HttpError(400, `Use at most ${MAX_NOTES} notes`);
  const ids = new Set();
  return input.notes.map((note) => {
    if (typeof note?.id !== 'string' || !/^[\w-]{1,80}$/.test(note.id) || ids.has(note.id)) throw new HttpError(400, 'Invalid note id');
    ids.add(note.id);
    if (!isTime(note.start)) throw new HttpError(400, 'Invalid note start time');
    if (note.end !== undefined && note.end !== null && (!isTime(note.end) || note.end <= note.start)) throw new HttpError(400, 'A note must end after it starts');
    const hasPoint = note.x !== undefined && note.x !== null;
    if (hasPoint && (!isUnit(note.x) || !isUnit(note.y))) throw new HttpError(400, 'Invalid note position');
    if (typeof note.comment !== 'string' || note.comment.length > 4000) throw new HttpError(400, 'Comment must be at most 4000 characters');
    const result = { id: note.id, start: note.start, comment: note.comment, resolved: Boolean(note.resolved) };
    if (note.end !== undefined && note.end !== null) result.end = note.end;
    if (hasPoint) { result.x = note.x; result.y = note.y; }
    return result;
  });
}

export function decodeJpegDataUrl(dataUrl) {
  const m = /^data:image\/jpeg;base64,(.+)$/s.exec(String(dataUrl ?? ''));
  if (!m) throw new HttpError(400, 'image must be a JPEG data URL');
  const buf = Buffer.from(m[1], 'base64');
  if (!buf.subarray(0, 3).equals(JPEG_MAGIC)) throw new HttpError(400, 'image is not a JPEG');
  if (buf.length > MAX_STILL_BYTES) throw new HttpError(413, 'Still must be under 5 MB');
  return buf;
}

/** Video files in projects and chats, with time-stamped review notes saved beside the project. */
export class Videos {
  constructor(config, store) {
    this.config = config;
    this.store = store;
    this.cache = new Map();
  }

  project(session) {
    const project = findProject(this.config, session.projectId);
    if (!project) throw new HttpError(404, 'Project no longer exists');
    return project;
  }

  projectVideos(dir) {
    const cached = this.cache.get(dir);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.files;
    const files = findFiles(dir, { match: VIDEO_PATTERN, minBytes: 1 });
    this.cache.set(dir, { at: Date.now(), files });
    return files;
  }

  list(session) {
    const project = this.project(session);
    const chatDir = this.store.filesDir(session.id);
    const chat = findFiles(chatDir, { match: VIDEO_PATTERN, minBytes: 1, maxDepth: 0 });
    const found = [], seen = new Set();
    // Chat files first: an upload or a clip an agent just returned should never be pushed out by the project's limit.
    for (const [file, inChat] of [...chat.map((f) => [f, true]), ...this.projectVideos(project.dir).map((f) => [f, false])]) {
      const key = path.resolve(file).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!contained(file, inChat ? chatDir : project.dir)) continue;
      found.push({ id: hash(file).slice(0, 24), title: path.basename(file, path.extname(file)).replaceAll('_', ' '),
        description: inChat ? `Chat files/${path.basename(file)}` : path.relative(project.dir, file).replaceAll('\\', '/'), source: file });
    }
    const counts = new Map();
    for (const v of found) counts.set(v.title, (counts.get(v.title) ?? 0) + 1);
    for (const v of found) if (counts.get(v.title) > 1) v.title = `${v.title} (${path.dirname(v.description)})`;
    return found;
  }

  publicList(session) {
    return this.list(session).map(({ id, title, description }) => ({ id, title, description }));
  }

  resolve(session, id) {
    const video = this.list(session).find((v) => v.id === id);
    if (!video) throw new HttpError(404, 'Video is unavailable. Refresh the video list.');
    return video;
  }

  /** Changes when the file is replaced. Hashing a multi-gigabyte video on every request would be too slow. */
  fileKey(video) {
    const stat = fs.statSync(video.source);
    return hash(`${stat.size}:${stat.mtimeMs}`).slice(0, 24);
  }

  reviewPath(session, video) {
    return path.join(this.project(session).dir, 'reviews', 'sketchpad', `video-${video.id}.json`);
  }

  stillsDir(session, video) {
    return path.join(this.project(session).dir, 'reviews', 'sketchpad', `video-${video.id}`);
  }

  stillPath(session, video, noteId) {
    if (!/^[\w-]{1,80}$/.test(noteId)) throw new HttpError(400, 'Invalid note id');
    return path.join(this.stillsDir(session, video), `${noteId}.jpg`);
  }

  review(session, video) {
    const file = this.reviewPath(session, video);
    const key = this.fileKey(video);
    const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { revision: 0, notes: [], fileKey: key };
    return { ...doc, stale: doc.fileKey !== key,
      notes: doc.notes.map((n) => ({ ...n, hasStill: fs.existsSync(this.stillPath(session, video, n.id)) })) };
  }

  describe(session, video) {
    return { id: video.id, title: video.title, description: video.description, source: video.source,
      size: fs.statSync(video.source).size, fileKey: this.fileKey(video), review: this.review(session, video) };
  }

  saveReview(session, video, input) {
    const notes = cleanNotes(input);
    const current = this.review(session, video);
    if (input.revision !== current.revision) throw new HttpError(409, 'These notes changed elsewhere. Reload notes before saving.');
    const duration = Number.isFinite(input.duration) && input.duration > 0 ? input.duration : current.duration ?? null;
    const doc = { video: video.id, title: video.title, source: video.source, fileKey: this.fileKey(video), duration,
      timeFrame: NOTE_FRAME, revision: current.revision + 1, notes, updatedAt: new Date().toISOString() };
    const file = this.reviewPath(session, video);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
    fs.renameSync(tmp, file);
    // Stills of deleted notes go with them.
    const dir = this.stillsDir(session, video);
    if (fs.existsSync(dir)) {
      const kept = new Set(notes.map((n) => `${n.id}.jpg`));
      for (const name of fs.readdirSync(dir)) if (!kept.has(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
    return this.review(session, video);
  }

  saveStill(session, video, noteId, dataUrl) {
    const buffer = decodeJpegDataUrl(dataUrl);
    const file = this.stillPath(session, video, noteId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buffer);
    return { ok: true };
  }

  /** What an agent gets: the review frozen at send time, with absolute paths to the video and stills. */
  snapshot(session, id, currentTime = null) {
    const video = this.resolve(session, id);
    const review = this.review(session, video);
    return { video: video.id, projectId: session.projectId, title: video.title, source: video.source,
      duration: review.duration ?? null, fileKey: this.fileKey(video), reviewRevision: review.revision, stale: review.stale,
      currentTime: isTime(currentTime) ? currentTime : null, timeFrame: NOTE_FRAME, reviewFile: this.reviewPath(session, video),
      notes: review.notes.map(({ hasStill, ...note }) => (hasStill ? { ...note, still: this.stillPath(session, video, note.id) } : note)) };
  }

  /** Stream an upload from the tablet straight to the chat's files, so large clips never sit in memory. */
  async upload(session, req, name) {
    const ext = path.extname(String(name ?? '')).toLowerCase();
    if (!VIDEO_PATTERN.test(ext)) throw new HttpError(400, 'Upload an MP4, MOV, M4V, WebM or MKV video');
    const base = path.basename(String(name), ext).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'video';
    const target = path.join(this.store.filesDir(session.id), `${base}-${newId()}${ext}`);
    await streamToFile(req, target);
    const listed = this.list(session).find((v) => path.resolve(v.source).toLowerCase() === target.toLowerCase());
    return { id: listed.id, title: listed.title, description: listed.description };
  }
}
