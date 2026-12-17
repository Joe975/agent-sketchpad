import fs from 'node:fs';

/** True while a process with this ID exists. EPERM means it exists but belongs to someone else. */
export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Decides whether a check-in's `until` condition has been met. Reads only the bytes a watched
 * file gained since the last look, so a large agent log costs little to poll.
 * A met condition sticks, so a check-in that has to wait for a busy chat keeps its reason.
 */
export class CheckInWatch {
  #state = new Map(); // check-in id -> { offset, reason }

  constructor({ alive = processAlive } = {}) {
    this.alive = alive;
  }

  /** Returns why the check-in should go now, or null to keep waiting. */
  check(checkIn, now = Date.now()) {
    const until = checkIn?.until;
    if (!until) return null;
    let state = this.#state.get(checkIn.id);
    if (!state) this.#state.set(checkIn.id, state = { offset: 0, reason: null });
    state.reason ??= this.#evaluate(until, checkIn.bookedAt, now, state);
    return state.reason;
  }

  forget(checkInId) {
    this.#state.delete(checkInId);
  }

  #evaluate(until, bookedAt, now, state) {
    if (until.pid && !this.alive(until.pid)) return `process ${until.pid} exited`;
    if (!until.file) return null;
    let stat = null;
    try {
      stat = fs.statSync(until.file);
    } catch {
      // Not written yet: counts as quiet since booking.
    }
    if (stat && until.contains && this.#contains(until.file, until.contains, stat.size, state)) {
      return `${until.file} contains ${until.contains}`;
    }
    if (stat && !until.contains && !until.quietMinutes) return `${until.file} appeared`;
    if (until.quietMinutes) {
      const lastChange = Math.max(bookedAt ?? 0, stat?.mtimeMs ?? 0);
      if (now - lastChange >= until.quietMinutes * 60_000) {
        return `${until.file} has not changed for ${until.quietMinutes} minutes, so the work may be stuck`;
      }
    }
    return null;
  }

  #contains(file, marker, size, state) {
    return fileContains(file, marker, size, state);
  }
}

/**
 * Whether the bytes added to `file` since state.offset contain `marker`. Reads in fixed-size
 * chunks, overlapping by the marker's length, and at most `maxBytes` per call, so a huge log
 * never lands in memory at once. state.offset records how far it got for the next call.
 */
export function fileContains(file, marker, size, state, { chunkBytes = 1 << 20, maxBytes = 16 << 20 } = {}) {
  const needle = Buffer.from(marker);
  if (size < state.offset) state.offset = 0; // Rewritten from scratch.
  const overlap = needle.length - 1;
  const chunk = Buffer.alloc(Math.max(chunkBytes, needle.length * 2));
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    let budget = maxBytes;
    while (budget > 0) {
      const start = Math.max(0, state.offset - overlap);
      if (size <= start || (start > 0 && size - start <= overlap)) return false;
      const read = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - start), start);
      if (read <= 0) return false;
      state.offset = start + read;
      if (chunk.subarray(0, read).includes(needle)) return true;
      budget -= read;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
