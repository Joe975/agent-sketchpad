import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './runs.js';
import { newId, isSafeId } from './ids.js';

export const MAX_STREAM_BYTES = 2 * 1024 * 1024 * 1024;
const KEEP_MS = 24 * 60 * 60 * 1000;

/** Stream a raw request body to `target`, so large files never sit in memory. Nothing is left behind on failure. */
export async function streamToFile(req, target) {
  const tooBig = () => new HttpError(413, 'Files must be under 2 GB');
  if (Number(req.headers['content-length']) >= MAX_STREAM_BYTES) throw tooBig();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.part`;
  let bytes = 0;
  req.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes >= MAX_STREAM_BYTES) req.destroy(tooBig());
  });
  try {
    await pipeline(req, fs.createWriteStream(tmp));
    if (!bytes) throw new HttpError(400, 'The file is empty');
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err instanceof HttpError ? err : new HttpError(400, 'Upload was interrupted');
  }
}

/**
 * Attachments too big for the JSON message. The tablet streams each one here first, then
 * names it in the message, which moves it into the chat. Unsent ones go after a day.
 */
export class Uploads {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'uploads');
    this.prune();
  }

  prune(now = Date.now()) {
    if (!fs.existsSync(this.dir)) return;
    for (const name of fs.readdirSync(this.dir)) {
      const file = path.join(this.dir, name);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (stat && now - stat.mtimeMs > KEEP_MS) fs.rmSync(file, { force: true });
    }
  }

  async receive(req) {
    this.prune();
    const id = newId();
    await streamToFile(req, path.join(this.dir, id));
    return { upload: id };
  }

  /** Copy a file out of one chat, ready to be moved into another. */
  async copy(file) {
    const target = path.join(this.dir, newId());
    await fs.promises.mkdir(this.dir, { recursive: true });
    await fs.promises.copyFile(file, target);
    return target;
  }

  /** Path of a finished upload. */
  resolve(id) {
    const file = isSafeId(id) ? path.join(this.dir, id) : null;
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'An uploaded file is missing. Send it again.');
    return file;
  }
}
