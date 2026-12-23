import fs from 'node:fs';
import path from 'node:path';
import { newId } from './ids.js';
import { HttpError } from './runs.js';
import { writeJsonAtomic } from './store.js';
import { REPEAT_DONE_FILE, MIN_REPEAT_MINUTES, MAX_REPEAT_MINUTES, MAX_REPEAT_SPAN_MS } from '../shared/repeat.js';

const BUSY_RETRY_MS = 60_000;
const SAVE_RETRY_MS = 1000;
const KEEP_ENDED_MS = 24 * 60 * 60_000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** A chat is still working if it runs, waits on a check-in or has messages queued. */
export function chatBusy(runs, sessionId) {
  if (runs.isRunning(sessionId)) return true;
  const session = runs.load(sessionId);
  return Boolean(session?.checkIn && !session.checkIn.error) || Boolean(session?.queue?.length);
}

/**
 * Repeating instructions: start a fresh chat with the same instruction every N minutes
 * until an end time. A new chat starts only once the previous one is idle (no run going,
 * no check-in booked, nothing queued). A run that saves REPEAT_DONE_FILE in its outbox ends
 * the repeat. Saved in one JSON file so they survive a restart.
 *
 * startChat({ projectId, agent, text, model, effort, title, repeat }) creates and starts a
 * chat and returns its session id.
 */
export class Repeats {
  #timers = new Map();
  #enabled = false;
  #saveRetry = null;

  constructor({ runs, file, startChat }) {
    Object.assign(this, { runs, file, startChat });
    this.items = readList(file);
  }

  list(projectId) {
    const now = Date.now();
    return this.items.filter((r) => r.projectId === projectId && (!r.endedAt || now - r.endedAt < KEEP_ENDED_MS));
  }

  create({ projectId, agent, text, model = '', effort = '', everyMinutes, until }) {
    const now = Date.now();
    if (!Number.isInteger(everyMinutes) || everyMinutes < MIN_REPEAT_MINUTES || everyMinutes > MAX_REPEAT_MINUTES) {
      throw new HttpError(400, `Repeat every ${MIN_REPEAT_MINUTES} to ${MAX_REPEAT_MINUTES} minutes`);
    }
    if (!Number.isSafeInteger(until) || until <= now) throw new HttpError(400, 'Choose a future end time');
    if (until > now + MAX_REPEAT_SPAN_MS) throw new HttpError(400, 'Choose an end time within 7 days');
    const repeat = { id: newId(), projectId, agent, text, model, effort, everyMinutes, until, createdAt: now, sessionIds: [] };
    this.#launch(repeat); // throws before saving if the first chat can't start
    this.items.push(repeat);
    this.#save();
    this.#arm(repeat);
    return repeat;
  }

  stop(id) {
    const repeat = this.items.find((r) => r.id === id);
    if (!repeat) return null;
    if (!repeat.endedAt) this.#end(repeat, 'stopped');
    return repeat;
  }

  start() {
    this.#enabled = true;
    for (const repeat of this.items) this.#arm(repeat);
  }

  stopTimers() {
    this.#enabled = false;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  #launch(repeat) {
    const run = repeat.sessionIds.length + 1;
    const title = `${repeat.text.split(/\r?\n/, 1)[0].slice(0, 100)} (run ${run})`;
    const sessionId = this.startChat({ ...repeat, title,
      repeat: { id: repeat.id, run, everyMinutes: repeat.everyMinutes, until: repeat.until } });
    repeat.sessionIds.push(sessionId);
    repeat.lastStartedAt = Date.now();
    repeat.nextAt = repeat.lastStartedAt + repeat.everyMinutes * 60_000;
    delete repeat.error;
  }

  #end(repeat, reason) {
    repeat.endedAt = Date.now();
    repeat.endReason = reason;
    delete repeat.nextAt;
    clearTimeout(this.#timers.get(repeat.id));
    this.#timers.delete(repeat.id);
    this.#save();
  }

  #arm(repeat, delay) {
    clearTimeout(this.#timers.get(repeat.id));
    this.#timers.delete(repeat.id);
    if (!this.#enabled || repeat.endedAt) return;
    const due = Math.min(repeat.nextAt ?? repeat.until, repeat.until);
    delay ??= Math.max(0, due - Date.now());
    this.#timers.set(repeat.id, setTimeout(() => this.#tick(repeat), Math.min(MAX_TIMEOUT_MS, delay)));
  }

  /** Did the previous run ask to stop the repeat? */
  #doneRequested(sessionId) {
    const session = this.runs.load(sessionId);
    return Boolean(session?.turns.some((t) => t.role === 'agent'
      && fs.existsSync(path.join(this.runs.store.outboxDir(sessionId, t.id), REPEAT_DONE_FILE))));
  }

  #tick(repeat) {
    this.#timers.delete(repeat.id);
    if (repeat.endedAt) return;
    const now = Date.now();
    const last = repeat.sessionIds.at(-1);
    try {
      if (last && this.#doneRequested(last)) return this.#end(repeat, 'done');
      if (now >= repeat.until) return this.#end(repeat, 'finished');
      if (repeat.nextAt > now) return this.#arm(repeat);
      if (last && chatBusy(this.runs, last)) return this.#arm(repeat, Math.min(BUSY_RETRY_MS, repeat.until - now));
    } catch (error) {
      // This runs in a timer, so an unreadable chat file would otherwise stop the server.
      console.error(`Could not check the last run of repeat ${repeat.id}; retrying:`, error);
      return this.#arm(repeat, BUSY_RETRY_MS);
    }
    try {
      this.#launch(repeat);
    } catch (error) {
      // Try again at the next interval rather than giving up on one bad start.
      repeat.error = error instanceof HttpError ? error.message : 'Sketchpad could not start the next run';
      repeat.nextAt = now + repeat.everyMinutes * 60_000;
      console.error(`Could not start repeat ${repeat.id}:`, error);
    }
    this.#save();
    this.#arm(repeat);
  }

  #save() {
    const now = Date.now();
    this.items = this.items.filter((r) => !r.endedAt || now - r.endedAt < KEEP_ENDED_MS);
    clearTimeout(this.#saveRetry);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeJsonAtomic(this.file, this.items);
    } catch (error) {
      // Memory holds the current list, so keep going and write it once the file is free.
      console.error('Could not save repeating instructions; retrying:', error);
      this.#saveRetry = setTimeout(() => this.#save(), SAVE_RETRY_MS);
      this.#saveRetry.unref();
    }
  }
}

function readList(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
