import fs from 'node:fs';
import path from 'node:path';
import { newId, isSafeId, isSafeFileName } from './ids.js';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const RENAME_RETRY_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_DELAYS = [10, 25, 50, 100];
const renameWait = new Int32Array(new SharedArrayBuffer(4));

export function isImageFile(name) {
  return IMAGE_EXT.has(path.extname(name).toLowerCase());
}

export function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  // A Windows reader can briefly hold the destination open during replacement.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (error) {
      const delay = RENAME_RETRY_DELAYS[attempt];
      if (!delay || !RENAME_RETRY_ERRORS.has(error.code)) throw error;
      Atomics.wait(renameWait, 0, 0, delay);
    }
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

/** True when the last reply finished after the user last looked at the session. Sessions without seenAt predate tracking and count as seen. */
export function isUnseen(session) {
  const last = session.turns.at(-1);
  return Boolean(last && last.role === 'agent' && last.status !== 'running' && last.finishedAt
    && session.seenAt !== undefined && last.finishedAt > session.seenAt);
}

/** Context window use from the newest agent turn that reported it. */
export function sessionContext(session) {
  for (let i = session.turns.length - 1; i >= 0; i--) {
    if (session.turns[i].context) return session.turns[i].context;
  }
  return null;
}

export function sessionSummary(s) {
  const last = s.turns.at(-1);
  return {
    id: s.id,
    title: s.title,
    projectId: s.projectId,
    agent: s.agent,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    turnCount: s.turns.length,
    lastStatus: last?.status ?? null,
    unseen: isUnseen(s),
    context: sessionContext(s),
    flagged: Boolean(s.flagged),
    ...(s.checkIn && !s.checkIn.error && { checkInAt: s.checkIn.runAt }),
    ...(s.continuation && !s.continuation.error && { continuesAt: s.continuation.runAt }),
    ...(s.main && { main: true }),
    ...(s.lead && { leadId: s.lead.id, leadHeard: s.lead.reported === last?.id }),
  };
}

/**
 * Sessions on disk:
 *   data/sessions/<id>/session.json   metadata + turns
 *   data/sessions/<id>/scene.json     Excalidraw scene (elements, appState, files)
 *   data/sessions/<id>/files/         sketches sent and images returned
 *   data/sessions/<id>/outbox/<turn>/ where an agent drops images for one reply
 */
export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.sessionsDir = path.join(dataDir, 'sessions');
    this.summaries = new Map(); // session id -> { key, summary }
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  sessionDir(id) {
    if (!isSafeId(id)) throw new Error(`bad session id: ${id}`);
    return path.join(this.sessionsDir, id);
  }

  filesDir(id) {
    return path.join(this.sessionDir(id), 'files');
  }

  outboxDir(id, turnId) {
    if (!isSafeId(turnId)) throw new Error(`bad turn id: ${turnId}`);
    return path.join(this.sessionDir(id), 'outbox', turnId);
  }

  /** Summaries of every chat, newest first. Only files that changed since the last call are read again. */
  listSessions() {
    const summaries = new Map();
    for (const name of fs.readdirSync(this.sessionsDir)) {
      if (!isSafeId(name)) continue;
      const file = path.join(this.sessionsDir, name, 'session.json');
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      const key = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
      let entry = this.summaries.get(name);
      if (entry?.key !== key) {
        try {
          const s = readJson(file, null);
          if (!s) continue;
          entry = { key, summary: sessionSummary(s) };
        } catch (error) {
          // One damaged or locked file must not hide every other chat, or stop the server starting.
          console.error(`Could not read ${file}:`, error.message);
          if (!entry) continue;
        }
      }
      summaries.set(name, entry);
    }
    this.summaries = summaries;
    return [...summaries.values()].map(({ summary }) => ({ ...summary })).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  createSession({ title, projectId, agent }) {
    const now = Date.now();
    const session = {
      id: newId(),
      title: title || `Sketch ${new Date(now).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`,
      projectId,
      agent,
      createdAt: now,
      updatedAt: now,
      seenAt: now,
      // Agent conversation ids, keyed by `${agent}:${projectId}`, so revisions resume the same chat.
      agentSessions: {},
      turns: [],
    };
    fs.mkdirSync(this.filesDir(session.id), { recursive: true });
    this.saveSession(session);
    return session;
  }

  getSession(id) {
    if (!isSafeId(id)) return null;
    return readJson(path.join(this.sessionDir(id), 'session.json'), null);
  }

  saveSession(session, { touch = true } = {}) {
    if (touch) session.updatedAt = Date.now();
    this.summaries.delete(session.id);
    writeJsonAtomic(path.join(this.sessionDir(session.id), 'session.json'), session);
  }

  /**
   * The chat is gone once session.json is. Agents leave folders in here that this account can't
   * open (sandboxed test runs do), so remove what we can and leave those rather than failing.
   */
  deleteSession(id) {
    const dir = this.sessionDir(id);
    const remove = (target) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    remove(path.join(dir, 'session.json'));
    const stuck = [];
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      try {
        remove(path.join(dir, name));
      } catch {
        stuck.push(name);
      }
    }
    if (stuck.length) console.error(`Deleted chat ${id}, but could not remove these from ${dir}: ${stuck.join(', ')}`);
    else remove(dir);
  }

  /** Save an image buffer into the session's files dir. Returns the file name. */
  saveImage(id, buffer, ext = '.png', prefix = 'img') {
    const name = `${prefix}-${newId()}${ext}`;
    fs.mkdirSync(this.filesDir(id), { recursive: true });
    fs.writeFileSync(path.join(this.filesDir(id), name), buffer);
    return name;
  }

  /** Save an attachment (a buffer, or a finished upload to move in) under a generated name that keeps a sanitized extension. */
  saveUpload(id, { name: originalName = 'file', buffer, source }) {
    const ext = path.extname(String(originalName)).toLowerCase();
    const safeExt = /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
    if (!source) return this.saveImage(id, buffer, safeExt, 'upload');
    const name = `upload-${newId()}${safeExt}`;
    fs.mkdirSync(this.filesDir(id), { recursive: true });
    fs.renameSync(source, path.join(this.filesDir(id), name));
    return name;
  }

  filePath(id, name) {
    if (!isSafeFileName(name)) return null;
    return path.join(this.filesDir(id), name);
  }

  /** Move images an agent left in its outbox into files/. Returns new file names. */
  collectOutbox(id, turnId, accept = isImageFile) {
    const dir = this.outboxDir(id, turnId);
    if (!fs.existsSync(dir)) return [];
    const names = fs.readdirSync(dir).filter((name) => accept(name) && fs.lstatSync(path.join(dir, name)).isFile()).sort();
    const out = [];
    for (const n of names) {
      const ext = path.extname(n).toLowerCase();
      const base = path.basename(n, ext).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'out';
      const target = `${base}-${newId()}${ext}`;
      fs.renameSync(path.join(dir, n), path.join(this.filesDir(id), target));
      out.push(target);
    }
    return out;
  }

  getScene(id) {
    return readJson(path.join(this.sessionDir(id), 'scene.json'), null);
  }

  /**
   * Save the canvas. The client only sends image files it hasn't sent before,
   * so files merge into what's stored; files no element references are dropped.
   */
  saveScene(id, { elements = [], appState = {}, files = {} }) {
    const prev = this.getScene(id) ?? { files: {} };
    const merged = { ...prev.files, ...files };
    const used = new Set(elements.filter((e) => !e.isDeleted && e.fileId).map((e) => e.fileId));
    const keptFiles = Object.fromEntries(Object.entries(merged).filter(([fid]) => used.has(fid)));
    const scene = { elements, appState, files: keptFiles, savedAt: Date.now() };
    writeJsonAtomic(path.join(this.sessionDir(id), 'scene.json'), scene);
    return { savedAt: scene.savedAt, fileIds: Object.keys(keptFiles) };
  }
}
