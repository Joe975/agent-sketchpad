import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { newId } from './ids.js';
import { HttpError } from './runs.js';
import { chatBusy } from './repeats.js';
import { writeJsonAtomic } from './store.js';
import { explorePrompt, runPrompt, followUpPrompt } from './schedule-prompt.js';
import { parseWhen, nextRun, parsePlan, planMarkdown, MAX_PLAN, MAX_ANSWER } from '../shared/schedule.js';

// Look at the clock at least this often: a timer set before the PC slept can fire late.
const MAX_WAIT_MS = 60_000;
const SAVE_RETRY_MS = 1000;
const START_RETRY_MS = 5 * 60_000;
// The run never waits for the user, but it gives an explorer that is still working this long to finish.
const EXPLORER_GRACE_MS = 15 * 60_000;
const KEEP_ENDED_MS = 7 * 24 * 60 * 60_000;
const MAX_INSTRUCTION = 8000;
const MAX_REPLY_CHARS = 2000;

const firstLine = (text) => text.split(/\r?\n/, 1)[0].slice(0, 90);
const newPlan = () => ({ status: 'exploring', text: '', questions: [], needs: [] });

/**
 * Scheduled tasks. Saving one starts an explorer chat (read-only) that writes a plan and
 * questions; the run is booked regardless and starts a fresh chat at its time. The explorer runs
 * once, and again when the instruction or agent changes. Saved in one JSON file.
 *
 * startChat({ projectId, agent, text, model, effort, title, schedule, readOnly }) creates and starts a
 * chat and returns its session id. `schedule` is { id, role: 'plan' | 'run', note }.
 * Events: 'change' (the list or a chat it points at changed).
 */
export class Schedules extends EventEmitter {
  #timers = new Map();
  #enabled = false;
  #saveRetry = null;

  constructor({ runs, file, startChat }) {
    super();
    Object.assign(this, { runs, file, startChat });
    this.items = readList(file);
    this.runs.on('session', (session) => this.#onSession(session));
  }

  /** Every task, with how its last run went. Booked ones first, soonest first. */
  list() {
    const now = Date.now();
    return this.items
      .filter((s) => !s.endedAt || now - s.endedAt < KEEP_ENDED_MS)
      .sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity) || (b.endedAt ?? 0) - (a.endedAt ?? 0))
      .map((s) => ({ ...s, lastRun: this.#lastRun(s) }));
  }

  create({ projectId, agent, text, model = '', effort = '', when }) {
    const now = Date.now();
    const schedule = { id: newId(), projectId, agent, model, effort, text: checkText(text), when: checkWhen(when, now),
      createdAt: now, plan: newPlan(), runs: [] };
    schedule.nextAt = nextRun(schedule.when, now);
    this.#explore(schedule); // throws before saving if the agent can't start
    this.items.push(schedule);
    this.#changed(schedule);
    return this.get(schedule.id);
  }

  get(id) {
    const schedule = this.#find(id);
    return { ...schedule, lastRun: this.#lastRun(schedule) };
  }

  /** Change the task. A new instruction or agent makes the old plan wrong, so the explorer runs again. */
  update(id, { text, agent, model, effort, when }) {
    const schedule = this.#find(id);
    const now = Date.now();
    const next = {
      text: text === undefined ? schedule.text : checkText(text),
      agent: agent ?? schedule.agent, model: model ?? schedule.model, effort: effort ?? schedule.effort,
    };
    const newWhen = when === undefined ? null : checkWhen(when, now);
    if (schedule.endedAt && !newWhen) throw new HttpError(400, 'Choose a new time to run it again');
    const replan = next.text !== schedule.text || next.agent !== schedule.agent;
    Object.assign(schedule, next);
    if (newWhen) {
      schedule.when = newWhen;
      schedule.nextAt = nextRun(newWhen, now);
      delete schedule.endedAt;
      delete schedule.error;
    }
    if (replan) this.#tryExplore(schedule);
    this.#changed(schedule);
    return this.get(id);
  }

  /** The user's edits to the plan: new text, answers by question id, or "the assumptions are fine". */
  updatePlan(id, { text, answers, accepted }) {
    const { plan } = this.#find(id);
    if (text !== undefined) {
      if (typeof text !== 'string' || !text.trim() || text.length > MAX_PLAN) throw new HttpError(400, `Enter a plan up to ${MAX_PLAN.toLocaleString(undefined)} characters`);
      if (plan.status === 'exploring') throw new HttpError(409, 'Wait for the explorer to finish');
    }
    const given = Object.entries(answers ?? {});
    for (const [questionId, answer] of given) {
      if (!plan.questions.some((q) => q.id === questionId)) throw new HttpError(409, 'The questions changed. Check them and answer again.');
      if (typeof answer !== 'string' || answer.length > MAX_ANSWER) throw new HttpError(400, 'Keep each answer under 2,000 characters');
    }
    if (accepted !== undefined && typeof accepted !== 'boolean') throw new HttpError(400, 'accepted must be true or false');
    if (text !== undefined && text.trim() !== plan.text) Object.assign(plan, { text: text.trim(), edited: true, status: 'ready' });
    for (const [questionId, answer] of given) plan.questions.find((q) => q.id === questionId).answer = answer.trim();
    if (accepted !== undefined) plan.accepted = accepted;
    this.#changed();
    return this.get(id);
  }

  replan(id) {
    const schedule = this.#find(id);
    if (this.#planning(schedule)) throw new HttpError(409, 'The explorer is already working');
    this.#explore(schedule);
    this.#changed(schedule);
    return this.get(id);
  }

  /** Run it now. A one-off is then finished; a recurring task keeps its next time. */
  runNow(id) {
    const schedule = this.#find(id);
    if (this.#planning(schedule)) throw new HttpError(409, 'Wait for the explorer to finish planning');
    if (this.#lastBusy(schedule)) throw new HttpError(409, 'The last run is still working');
    this.#launch(schedule, Date.now());
    this.#changed(schedule);
    return this.get(id);
  }

  /** Forget the task. A run already going carries on; an explorer has nothing left to plan, so it stops. */
  remove(id) {
    const schedule = this.#find(id);
    this.items = this.items.filter((s) => s !== schedule);
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    if (this.#planning(schedule)) this.runs.cancel(schedule.plan.sessionId);
    this.#changed();
  }

  /** Extra instructions for a message the user sends in a planning chat, while its task is still booked. */
  followUpNote(session) {
    if (session.schedule?.role !== 'plan') return null;
    const schedule = this.items.find((s) => s.id === session.schedule.id);
    return schedule && !schedule.endedAt && schedule.plan.sessionId === session.id ? followUpPrompt(schedule) : null;
  }

  /** The user deleted a chat. If it was still planning, no plan is coming. */
  forgetChat(sessionId) {
    const schedule = this.items.find((s) => s.plan.sessionId === sessionId || s.runs.some((run) => run.sessionId === sessionId));
    if (!schedule) return;
    const { plan } = schedule;
    if (plan.sessionId === sessionId && plan.status === 'exploring') Object.assign(plan, { status: 'failed', error: 'The planning chat was deleted' });
    this.#changed();
  }

  start() {
    this.#enabled = true;
    for (const schedule of this.items) {
      const { plan } = schedule;
      if (plan.status === 'exploring' && !this.#planning(schedule)) {
        Object.assign(plan, { status: 'failed', error: 'Sketchpad restarted while the explorer was working' });
      }
      this.#arm(schedule);
    }
  }

  stopTimers() {
    this.#enabled = false;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  #find(id) {
    const schedule = this.items.find((s) => s.id === id);
    if (!schedule) throw new HttpError(404, 'That scheduled task is gone');
    return schedule;
  }

  #planning(schedule) {
    return Boolean(schedule.plan.sessionId) && this.runs.isRunning(schedule.plan.sessionId);
  }

  #lastBusy(schedule) {
    const last = schedule.runs.at(-1);
    return Boolean(last) && chatBusy(this.runs, last.sessionId);
  }

  #lastRun(schedule) {
    const last = schedule.runs.at(-1);
    if (!last) return null;
    const session = this.runs.load(last.sessionId);
    const turn = session?.turns.findLast((t) => t.role === 'agent');
    if (!turn) return { ...last, status: 'deleted', text: '' };
    return { ...last, status: turn.status, text: (turn.text ?? '').slice(0, MAX_REPLY_CHARS), waiting: chatBusy(this.runs, last.sessionId) };
  }

  #historyPath(sessionId) {
    return this.runs.load(sessionId) ? path.join(this.runs.store.sessionDir(sessionId), 'session.json') : null;
  }

  #explore(schedule) {
    const old = this.#planning(schedule) ? schedule.plan.sessionId : null;
    const sessionId = this.startChat({ projectId: schedule.projectId, agent: schedule.agent, text: schedule.text,
      model: schedule.model, effort: schedule.effort, title: `Plan: ${firstLine(schedule.text)}`, readOnly: true,
      schedule: { id: schedule.id, role: 'plan', note: explorePrompt(schedule) } });
    schedule.plan = { ...newPlan(), sessionId };
    if (old) this.runs.cancel(old);
  }

  /** The run stays booked even when the explorer can't start. */
  #tryExplore(schedule) {
    try {
      this.#explore(schedule);
    } catch (error) {
      schedule.plan = { ...newPlan(), status: 'failed', error: message(error, 'Sketchpad could not start the explorer') };
      console.error(`Could not start the explorer for scheduled task ${schedule.id}:`, error);
    }
  }

  #onSession(session) {
    const tag = session.schedule;
    if (!tag) return;
    const schedule = this.items.find((s) => s.id === tag.id);
    if (!schedule) return;
    if (tag.role === 'plan' && schedule.plan.sessionId === session.id) this.#readPlan(schedule, session);
    this.emit('change');
  }

  /** Take the plan from the planning chat's newest finished reply, once per reply. */
  #readPlan(schedule, session) {
    const { plan } = schedule;
    const turn = session.turns.at(-1);
    if (turn?.role !== 'agent' || turn.status === 'running' || plan.turnId === turn.id || this.runs.isRunning(session.id)) return;
    plan.turnId = turn.id;
    const first = plan.status === 'exploring';
    const parsed = turn.status === 'done' ? parsePlan(turn.text) : null;
    if (parsed) {
      const answers = new Map(plan.questions.map((q) => [q.question, q.answer]));
      Object.assign(plan, { status: 'ready', text: parsed.plan, needs: parsed.needs,
        questions: parsed.questions.map((q) => ({ id: newId(), ...q, answer: answers.get(q.question) ?? '' })) });
      for (const key of ['edited', 'accepted', 'usedAt', 'error']) delete plan[key];
      turn.text = planMarkdown(parsed);
      this.runs.save(session, { touch: false });
    } else if (first && turn.status === 'done' && turn.text.trim()) {
      // No usable block: the reply itself is still a better start than nothing.
      Object.assign(plan, { status: 'ready', text: turn.text.trim().slice(0, MAX_PLAN) });
    } else if (first) {
      Object.assign(plan, { status: 'failed', error: turn.status === 'cancelled' ? 'The explorer was stopped' : (turn.text || 'The explorer gave no reply').slice(0, 300) });
    }
    this.#save();
  }

  #launch(schedule, dueAt) {
    const now = Date.now();
    const { plan } = schedule;
    const last = this.#lastRun(schedule);
    const previous = last && last.status !== 'deleted' ? { ...last, historyPath: this.#historyPath(last.sessionId) } : null;
    const note = runPrompt(schedule, { dueAt, now, previous, planHistory: plan.sessionId ? this.#historyPath(plan.sessionId) : null });
    const day = new Date(now).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const sessionId = this.startChat({ projectId: schedule.projectId, agent: schedule.agent, text: schedule.text,
      model: schedule.model, effort: schedule.effort, title: `${firstLine(schedule.text)} (scheduled ${day})`,
      schedule: { id: schedule.id, role: 'run', note } });
    schedule.runs = [...schedule.runs, { sessionId, startedAt: now, dueAt }].slice(-20);
    plan.usedAt = now;
    delete schedule.error;
    if (schedule.when.type === 'once') {
      schedule.endedAt = now;
      schedule.nextAt = null;
    } else if (!schedule.nextAt || schedule.nextAt <= now) {
      schedule.nextAt = nextRun(schedule.when, now); // one catch-up, however many times were missed
    }
  }

  #arm(schedule, delay) {
    clearTimeout(this.#timers.get(schedule.id));
    this.#timers.delete(schedule.id);
    if (!this.#enabled || schedule.endedAt || !schedule.nextAt) return;
    delay ??= Math.max(0, schedule.nextAt - Date.now());
    this.#timers.set(schedule.id, setTimeout(() => this.#tick(schedule), Math.min(MAX_WAIT_MS, delay)));
  }

  #tick(schedule) {
    this.#timers.delete(schedule.id);
    const now = Date.now();
    if (schedule.endedAt || !schedule.nextAt) return;
    if (schedule.nextAt > now) return this.#arm(schedule);
    if (schedule.retryAt > now) return this.#arm(schedule, schedule.retryAt - now);
    delete schedule.retryAt;
    try {
      if (this.#lastBusy(schedule)) return this.#arm(schedule, MAX_WAIT_MS);
    } catch (error) {
      // This runs in a timer, so an unreadable chat file would otherwise stop the server.
      console.error(`Could not check the last run of scheduled task ${schedule.id}; retrying:`, error);
      return this.#arm(schedule, MAX_WAIT_MS);
    }
    if (this.#planning(schedule) && now < schedule.nextAt + EXPLORER_GRACE_MS) return this.#arm(schedule, MAX_WAIT_MS);
    try {
      this.#launch(schedule, schedule.nextAt);
    } catch (error) {
      schedule.error = message(error, 'Sketchpad could not start the run');
      schedule.retryAt = now + START_RETRY_MS;
      console.error(`Could not start scheduled task ${schedule.id}:`, error);
    }
    this.#changed(schedule);
  }

  #changed(schedule) {
    this.#save();
    if (schedule) this.#arm(schedule);
    this.emit('change');
  }

  #save() {
    const now = Date.now();
    this.items = this.items.filter((s) => !s.endedAt || now - s.endedAt < KEEP_ENDED_MS);
    clearTimeout(this.#saveRetry);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeJsonAtomic(this.file, this.items);
    } catch (error) {
      // Memory holds the current list, so keep going and write it once the file is free.
      console.error('Could not save the scheduled tasks; retrying:', error);
      this.#saveRetry = setTimeout(() => this.#save(), SAVE_RETRY_MS);
      this.#saveRetry.unref?.();
    }
  }
}

const message = (error, fallback) => (error instanceof HttpError ? error.message : fallback);

function checkText(text) {
  const instruction = typeof text === 'string' ? text.trim() : '';
  if (!instruction || instruction.length > MAX_INSTRUCTION) throw new HttpError(400, 'Enter an instruction up to 8,000 characters');
  return instruction;
}

function checkWhen(value, now) {
  const { when, error } = parseWhen(value, now);
  if (error) throw new HttpError(400, error);
  return when;
}

function readList(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not read the scheduled tasks:', error);
    return [];
  }
}
