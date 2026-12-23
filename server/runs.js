import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { newId } from './ids.js';
import { buildPrompt, goalCommand, isGoalControl } from './agents/prompt.js';
import { findProject } from './projects.js';
import { continuationTurn } from '../shared/continuation.js';
import { CHECK_IN_FILE, MAX_CHECK_INS_PER_DAY, parseCheckIn, recentCheckIns } from '../shared/check-in.js';
import { findChatIds } from '../shared/chat-ref.js';
import { CheckInWatch } from './check-in-watch.js';
import { VIDEO_PATTERN } from '../shared/video-files.js';

const MAX_LOG = 400;
const CHECK_IN_BUSY_RETRY_MS = 60_000;
const CHECK_IN_POLL_MS = 30_000;
const FINAL_SAVE_RETRY_MS = 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * The context window to show before the agent reports its own (it does so at the end of a run).
 * Reuse the last window this chat reported; otherwise only a model name that says so. Never guess a size.
 */
export function contextWindow(session, model, agent = session.agent, projectId = session.projectId) {
  const known = session.turns.findLast((t) => t.agent === agent && t.projectId === projectId && t.context?.window)?.context.window;
  if (known) return known;
  return /1m/i.test(model ?? '') ? 1_000_000 : null;
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Starts agent runs and tracks them. While a session has a run going, its live
 * object here is the source of truth; load()/save() hide that from callers.
 * Events: 'session' (full session), 'event' ({ sessionId, turnId, event }).
 */
export class Runs extends EventEmitter {
  #continuationTimers = new Map();
  #checkInTimers = new Map();
  #continuationsEnabled = false;

  constructor({ store, models, videos, config, adapters, approvals, approvalUrl, mcpScript, chatsUrl, chatsScript, helpersUrl, helpersScript, checkInWatch = new CheckInWatch() }) {
    super();
    Object.assign(this, { store, models, videos, config, adapters, approvals, approvalUrl, mcpScript, chatsUrl, chatsScript, helpersUrl, helpersScript, checkInWatch });
    this.mainChat = null; // set by MainChat, which writes the prompts for its own session
    this.helpers = null; // set by HelperChats
    /** (session) => extra instructions for a message in a scheduled task's planning chat, or null. */
    this.planningNote = () => null;
    this.active = new Map(); // sessionId -> { session, handle, turnId, secret }
    this.#markInterrupted();
  }

  /** Runs can't survive a server restart; mark leftovers so the tablet doesn't wait forever. */
  #markInterrupted() {
    for (const { id } of this.store.listSessions()) {
      const s = this.store.getSession(id);
      let changed = false;
      for (const t of s.turns) {
        if (t.status === 'running') {
          t.status = 'interrupted';
          t.text ||= 'The server restarted while this was running.';
          t.finishedAt = Date.now(); // counts as a reply the user has not opened
          changed = true;
        }
      }
      if (changed) this.store.saveSession(s);
    }
  }

  isRunning(sessionId) {
    return this.active.has(sessionId);
  }

  load(sessionId) {
    return this.active.get(sessionId)?.session ?? this.store.getSession(sessionId);
  }

  save(session, options) {
    const live = this.active.get(session.id);
    if (live && live.session !== session) Object.assign(live.session, session);
    session = live?.session ?? session;
    if (session.continuation && continuationTurn(session)?.id !== session.continuation.turnId) {
      delete session.continuation;
    }
    this.store.saveSession(session, options);
    this.#armContinuation(session);
    this.#armCheckIn(session);
    this.emit('session', session);
  }

  cancelCheckIn(sessionId, checkInId) {
    const session = this.load(sessionId);
    if (!session?.checkIn || session.checkIn.id !== checkInId) return false;
    this.checkInWatch.forget(checkInId);
    delete session.checkIn;
    this.save(session, { touch: false });
    return true;
  }

  /** Send a booked check-in now instead of waiting for its time. */
  sendCheckInNow(sessionId, checkInId) {
    const session = this.load(sessionId);
    const scheduled = session?.checkIn;
    if (!scheduled || scheduled.id !== checkInId || scheduled.error) throw new HttpError(404, 'That check-in is no longer booked');
    if (this.isRunning(sessionId)) throw new HttpError(409, 'Wait for the current reply to finish');
    return this.submit(sessionId, { text: scheduled.note, model: scheduled.model, effort: scheduled.effort, checkIn: { ...scheduled, reason: 'Check in now was pressed' } });
  }

  /** Book the check-in the agent asked for in its outbox. Returns a note for the user when it can't. */
  #bookCheckIn(session, turn) {
    const file = path.join(this.store.outboxDir(session.id, turn.id), CHECK_IN_FILE);
    if (!fs.existsSync(file)) return null;
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
      fs.rmSync(file, { force: true });
    } catch (error) {
      return `Check-in not booked: ${error.message}`;
    }
    const request = parseCheckIn(raw);
    if (request.error) return `Check-in not booked: ${request.error}.`;
    const now = Date.now();
    if (recentCheckIns(session, now) >= MAX_CHECK_INS_PER_DAY) {
      return `Check-in not booked: ${MAX_CHECK_INS_PER_DAY} check-ins already ran in this chat in the last 24 hours.`;
    }
    session.checkIn = { id: newId(), turnId: turn.id, note: request.note, runAt: now + request.minutes * 60_000,
      bookedAt: now, model: turn.model, effort: turn.effort };
    if (request.until) session.checkIn.until = request.until;
    return null;
  }

  #clearCheckInTimer(sessionId) {
    clearTimeout(this.#checkInTimers.get(sessionId));
    this.#checkInTimers.delete(sessionId);
  }

  #armCheckIn(session, delay) {
    this.#clearCheckInTimer(session.id);
    const scheduled = session.checkIn;
    if (!this.#continuationsEnabled || !scheduled || scheduled.error) return;
    // A check-in that waits on a process or file looks every CHECK_IN_POLL_MS until its latest time.
    delay ??= Math.min(MAX_TIMEOUT_MS, scheduled.until ? CHECK_IN_POLL_MS : Infinity, Math.max(0, scheduled.runAt - Date.now()));
    this.#checkInTimers.set(session.id, setTimeout(() => this.#sendCheckIn(session.id), delay));
  }

  #sendCheckIn(sessionId) {
    this.#checkInTimers.delete(sessionId);
    let session;
    try {
      session = this.load(sessionId);
      const scheduled = session?.checkIn;
      if (!scheduled || scheduled.error) return;
      const now = Date.now();
      let reason = scheduled.runAt > now ? this.#wakeReason(scheduled, now) : null;
      if (scheduled.runAt > now && !reason) return this.#armCheckIn(session);
      reason ??= scheduled.until ? 'the latest time you set was reached and nothing you watched for happened' : null;
      // The user or a queued message is using the chat. Try again shortly.
      if (this.isRunning(sessionId)) return this.#armCheckIn(session, CHECK_IN_BUSY_RETRY_MS);
      try {
        this.submit(sessionId, { text: scheduled.note, model: scheduled.model, effort: scheduled.effort, checkIn: { ...scheduled, reason } });
      } catch (error) {
        scheduled.error = error instanceof HttpError ? error.message : 'Sketchpad could not send the check-in';
        this.save(session, { touch: false });
        console.error(`Could not send check-in for Sketchpad session ${sessionId}:`, error);
      }
    } catch (error) {
      console.error(`Could not update check-in for Sketchpad session ${sessionId}; retrying:`, error);
      this.#checkInTimers.set(sessionId, setTimeout(() => this.#sendCheckIn(sessionId), FINAL_SAVE_RETRY_MS));
    }
  }

  #wakeReason(scheduled, now) {
    try {
      return this.checkInWatch.check(scheduled, now);
    } catch (error) {
      console.error(`Could not check the check-in condition for ${scheduled.id}:`, error);
      return null;
    }
  }

  scheduleContinuation(sessionId, { turnId, runAt }) {
    const session = this.load(sessionId);
    if (!session) throw new HttpError(404, 'No such session');
    const turn = continuationTurn(session);
    if (!turn || turn.id !== turnId || this.isRunning(sessionId)) {
      throw new HttpError(409, 'This chat is no longer waiting for its usage limit to reset');
    }
    if (!Number.isSafeInteger(runAt) || runAt <= Date.now() || runAt > 8.64e15) {
      throw new HttpError(400, 'Choose a future date and time');
    }
    if (session.continuation && !session.continuation.error) throw new HttpError(409, 'A continuation is already scheduled');
    session.continuation = { id: newId(), turnId, runAt };
    this.save(session, { touch: false });
    return session.continuation;
  }

  cancelContinuation(sessionId, continuationId) {
    const session = this.load(sessionId);
    if (!session?.continuation || session.continuation.id !== continuationId) return false;
    delete session.continuation;
    this.save(session, { touch: false });
    return true;
  }

  startContinuations() {
    this.#continuationsEnabled = true;
    for (const { id } of this.store.listSessions()) {
      const session = this.store.getSession(id);
      this.#armContinuation(session);
      this.#armCheckIn(session);
    }
  }

  /** Stops both usage-limit continuations and agent check-ins. */
  stopContinuations() {
    this.#continuationsEnabled = false;
    for (const id of this.#continuationTimers.keys()) this.#clearContinuationTimer(id);
    for (const id of this.#checkInTimers.keys()) this.#clearCheckInTimer(id);
  }

  #clearContinuationTimer(sessionId) {
    clearTimeout(this.#continuationTimers.get(sessionId));
    this.#continuationTimers.delete(sessionId);
  }

  #armContinuation(session) {
    this.#clearContinuationTimer(session.id);
    const scheduled = session.continuation;
    if (!this.#continuationsEnabled || !scheduled || scheduled.error) return;
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, scheduled.runAt - Date.now()));
    const timer = setTimeout(() => this.#sendContinuation(session.id), delay);
    this.#continuationTimers.set(session.id, timer);
  }

  #sendContinuation(sessionId) {
    this.#continuationTimers.delete(sessionId);
    try {
      const session = this.load(sessionId);
      const scheduled = session?.continuation;
      if (!scheduled || scheduled.error) return;
      if (scheduled.runAt > Date.now()) return this.#armContinuation(session);
      const turn = continuationTurn(session);
      if (!turn || turn.id !== scheduled.turnId || this.isRunning(sessionId)) {
        this.cancelContinuation(sessionId, scheduled.id);
        return;
      }
      try {
        this.submit(sessionId, { text: 'Continue.', model: turn.model, effort: turn.effort, main: turn.main });
      } catch (error) {
        scheduled.error = error instanceof HttpError ? error.message : 'Sketchpad could not start the continuation';
        this.save(session, { touch: false });
        console.error(`Could not start scheduled continuation for Sketchpad session ${sessionId}:`, error);
      }
    } catch (error) {
      // A temporary file lock can block both the send and recording the failure.
      console.error(`Could not update scheduled continuation for Sketchpad session ${sessionId}; retrying:`, error);
      this.#continuationTimers.set(sessionId, setTimeout(() => this.#sendContinuation(sessionId), FINAL_SAVE_RETRY_MS));
    }
  }

  /** Record the sketch and instruction, then start the session's agent on them. */
  /** main: { kind, finished? } for turns Sketchpad sends in the main chat. viaMain: the main chat wrote this for the user. */
  /** model/effort: '' or null means the CLI's own default. The caller validates them against the agent's catalog. */
  /** savedImage: a sketch already saved in this chat. */
  /** viaLead: the chat that leads this helper wrote it. helperReport: { helpers } when Sketchpad sends a lead its helpers' results. */
  /** schedule: { id, role, note } when Sketchpad starts this turn itself for a scheduled task. readOnly: the agent may look but not change anything, and nobody is asked. */
  submit(sessionId, { text = '', imageBuffer = null, savedImage = null, attachments = [], savedFiles = null, model = '', effort = '', reviewModelId = null, reviewModelHash, reviewRevision, reviewVideoId = null, reviewVideoRevision, reviewVideoTime = null, checkIn = null, handoffAgent = null, fresh = false, goal = false, repeat = null, main = null, viaMain = false, viaLead = false, helperReport = null, schedule = null, readOnly = false, queueId = null }) {
    const session = this.store.getSession(sessionId);
    if (!session) throw new HttpError(404, 'No such session');
    if (this.isRunning(sessionId)) throw new HttpError(409, 'An agent is already working on this session');
    if (session.main && (handoffAgent || goal)) throw new HttpError(409, 'The main chat has no handoff or goals');
    main = session.main ? main ?? { kind: 'chat' } : null;
    const bookingTurn = checkIn && session.turns.find((turn) => turn.id === checkIn.turnId);
    const agent = handoffAgent ?? bookingTurn?.agent ?? session.agent;
    const projectId = bookingTurn?.projectId ?? session.projectId;
    const entry = this.adapters[agent];
    if (!entry) throw new HttpError(400, `Agent "${agent}" is not enabled`);
    const project = findProject(this.config, projectId);
    if (!project) throw new HttpError(400, `Project "${projectId}" not found`);
    const modelReview = reviewModelId ? this.models.snapshot(session, reviewModelId) : null;
    if (modelReview && ((reviewModelHash !== undefined && reviewModelHash !== modelReview.modelHash)
      || (reviewRevision !== undefined && reviewRevision !== modelReview.reviewRevision))) {
      throw new HttpError(409, 'The model or notes changed after this view was captured. Return to Models and capture it again.');
    }
    const videoReview = reviewVideoId ? this.videos.snapshot(session, reviewVideoId, reviewVideoTime) : null;
    if (videoReview && reviewVideoRevision !== undefined && reviewVideoRevision !== videoReview.reviewRevision) {
      throw new HttpError(409, 'The video notes changed after this was captured. Return to Videos and send again.');
    }
    if (!handoffAgent && !text.trim() && !imageBuffer && !savedImage && !modelReview && !videoReview &&!attachments.length && !savedFiles?.length) {
      throw new HttpError(400, 'Send a sketch, an instruction, or both');
    }
    if (fresh && !handoffAgent) throw new HttpError(400, 'A fresh session starts with a handoff');
    if (goal && (handoffAgent || checkIn)) throw new HttpError(400, 'A goal must be sent as its own message');
    if (goal && !text.trim()) throw new HttpError(400, 'Describe the goal');

    const imageFile = savedImage ?? (imageBuffer ? this.store.saveImage(sessionId, imageBuffer, '.png', 'sketch') : null);
    const now = Date.now();
    const files = savedFiles ?? attachments.map((item) => ({ name: item.name, file: this.store.saveUpload(sessionId, item) }));
    const userTurn = { id: newId(), role: 'user', text, images: imageFile ? [imageFile] : [], createdAt: now };
    if (files.length) userTurn.files = files;
    if (checkIn) userTurn.checkIn = checkIn.reason ? { bookedAt: checkIn.bookedAt, reason: checkIn.reason } : { bookedAt: checkIn.bookedAt };
    if (handoffAgent) userTurn.handoff = fresh ? { fromAgent: session.agent, toAgent: agent, fresh: true } : { fromAgent: session.agent, toAgent: agent };
    if (goal) userTurn.goal = true;
    if (repeat) userTurn.repeat = { id: repeat.id, run: repeat.run };
    if (schedule) {
      userTurn.schedule = { id: schedule.id, role: schedule.role };
      session.schedule = userTurn.schedule;
    }
    if (viaMain) userTurn.viaMain = true;
    if (viaLead) userTurn.viaLead = true;
    if (helperReport) userTurn.helperReport = helperReport;
    if (main && main.kind !== 'chat') userTurn.main = main;
    if (modelReview) {
      const name = `model-review-${userTurn.id}.json`;
      fs.writeFileSync(this.store.filePath(sessionId, name), JSON.stringify(modelReview, null, 2) + '\n');
      userTurn.modelReview = { ...modelReview, snapshotFile: name };
    }
    if (videoReview) {
      const name = `video-review-${userTurn.id}.json`;
      fs.writeFileSync(this.store.filePath(sessionId, name), JSON.stringify(videoReview, null, 2) + '\n');
      userTurn.videoReview = { video: videoReview.video, projectId: videoReview.projectId, title: videoReview.title,
        notes: videoReview.notes.length, snapshotFile: name };
    }
    const turn = {
      id: newId(),
      role: 'agent',
      agent,
      projectId,
      model: model || null,
      effort: effort || null,
      status: 'running',
      text: '',
      log: [],
      images: [],
      createdAt: now,
      ...(main && { main }),
    };
    session.turns.push(userTurn, turn);

    const sessionDir = this.store.sessionDir(sessionId);
    const outboxDir = this.store.outboxDir(sessionId, turn.id);
    const runDir = path.join(sessionDir, 'runs', turn.id);
    fs.mkdirSync(outboxDir, { recursive: true });
    fs.mkdirSync(runDir, { recursive: true });

    const key = `${agent}:${projectId}`;
    // A fresh handoff starts a new harness session; the chat history file carries the context instead.
    // So does the daily plan, which keeps the main chat's context small.
    // A helper's own copy of the project. Once it is gone, a new agent session starts in the project itself,
    // because the CLIs tie a conversation to its folder.
    const ownCopy = session.worktree?.projectId === projectId ? session.worktree : null;
    const worktree = ownCopy && fs.existsSync(path.join(ownCopy.dir, '.git')) ? ownCopy : null;
    const lostWorktree = Boolean(ownCopy && !worktree);
    if (lostWorktree) delete session.worktree;
    const resumeId = fresh || lostWorktree || main?.kind === 'plan' ? null : session.agentSessions?.[key] ?? null;
    const imagePath = imageFile ? this.store.filePath(sessionId, imageFile) : null;
    const reviewPath = userTurn.modelReview ? this.store.filePath(sessionId, userTurn.modelReview.snapshotFile) : null;
    const videoReviewPath = userTurn.videoReview ? this.store.filePath(sessionId, userTurn.videoReview.snapshotFile) : null;
    const handoff = userTurn.handoff && {
      sessionId, historyPath: path.join(sessionDir, 'session.json'), userTurnId: userTurn.id,
      fromAgent: session.agent, toAgent: agent, fresh, fromAgentSessionId: session.agentSessions?.[`${session.agent}:${projectId}`],
    };
    // Chat IDs the user pasted in (from Copy reference) that name another saved chat.
    const chatRefs = checkIn ? [] : findChatIds(text).filter((id) => id !== sessionId).flatMap((id) => {
      const other = this.store.getSession(id);
      if (!other) return [];
      return [{ id, title: other.title, projectName: findProject(this.config, other.projectId)?.name ?? other.projectId,
        historyPath: path.join(this.store.sessionDir(id), 'session.json') }];
    });
    const uploads = files.map((f) => ({ name: f.name, path: this.store.filePath(sessionId, f.file) }));
    const canLead = !main && !readOnly && !this.helpers?.leadOf(session) && Boolean(entry.adapter.canLead?.({ goal }));
    const helper = main ? null : this.helpers?.promptParts(session, { helperReport, canLead, worktree, lostWorktree });
    const context = main ? this.mainChat.prompt({ session, main, text, imagePath, uploads }) : buildPrompt({ text, imagePath, imageMode: entry.adapter.imageMode, outboxDir, projectName: project.name, reviewPath, videoReviewPath,
      uploads, checkIn: Boolean(checkIn), checkInReason: checkIn?.reason ?? null, handoff, goal, chatRefs, repeat, viaMain, viaLead, helper, readOnly, userName: this.config.userName,
      scheduled: Boolean(schedule), scheduleNote: schedule?.note ?? this.planningNote(session) });
    // A goal's message must be the bare /goal command, so Sketchpad's context goes in as extra system instructions.
    const prompt = goal ? goalCommand(text) : context;
    const systemContext = goal && !isGoalControl(text) ? context : null;

    // Save the switch, new turn and any queue changes together.
    if (handoffAgent && agent !== session.agent && session.queue?.length) {
      session.queue = session.queue.map((item) => ({ ...item, model, effort }));
    }
    if (handoffAgent) session.agent = agent;
    if (fresh && session.agentSessions?.[key]) {
      const { [key]: _dropped, ...rest } = session.agentSessions;
      session.agentSessions = rest;
    }
    if (queueId) session.queue = session.queue?.filter((item) => item.id !== queueId);
    delete session.continuation;
    if (checkIn && session.checkIn?.id === checkIn.id) {
      delete session.checkIn;
      this.checkInWatch.forget(checkIn.id);
    }
    this.store.saveSession(session);
    this.#clearContinuationTimer(sessionId);
    if (!session.checkIn) this.#clearCheckInTimer(sessionId);
    const secret = this.approvals.registerRun({ runId: turn.id, sessionId, turnId: turn.id, agent, projectId, ...(main && { main }), ...(canLead && { canLead }) });
    const live = { session, turnId: turn.id, secret, handle: null };
    this.active.set(sessionId, live);
    this.emit('session', session);

    let lastText = null;
    let resultText = null;
    let resultSeen = false;
    let isError = false;
    let errorMsg = null;
    let saveTimer = null;
    const saveSoon = () => {
      saveTimer ??= setTimeout(() => {
        saveTimer = null;
        if (this.active.get(sessionId) !== live) return;
        try {
          this.store.saveSession(session);
        } catch (error) {
          console.error(`Could not save progress for Sketchpad session ${sessionId}:`, error);
        }
      }, 1000);
    };

    const onEvent = (ev) => {
      if (this.active.get(sessionId) !== live) return;
      if (ev.type === 'session') {
        session.agentSessions = { ...session.agentSessions, [key]: ev.agentSessionId };
      } else if (ev.type === 'usage') {
        const window = ev.window ?? turn.context?.window ?? contextWindow(session, model, agent, projectId);
        turn.context = { used: ev.used ?? turn.context?.used ?? 0, window };
        this.emit('event', { sessionId, turnId: turn.id, event: { type: 'usage', context: turn.context } });
        saveSoon();
        return;
      } else {
        if (ev.type === 'text') lastText = ev.text;
        if (ev.type === 'result') {
          // One process can print several results: a resumed session may first answer a
          // queued background-task notice. Keep every non-empty one, in order.
          if (ev.text?.trim()) resultText = resultText ? `${resultText}\n\n${ev.text}` : ev.text;
          resultSeen = true;
          isError ||= ev.isError;
        }
        if (ev.type === 'error') errorMsg = ev.message;
        turn.log.push({ ...ev, ts: Date.now() });
        if (turn.log.length > MAX_LOG) turn.log.splice(0, turn.log.length - MAX_LOG);
      }
      this.emit('event', { sessionId, turnId: turn.id, event: ev });
      saveSoon();
    };

    try {
      live.handle = entry.adapter.start({
        prompt,
        systemContext,
        text,
        imagePath,
        cwd: worktree?.dir ?? project.dir,
        addDirs: [sessionDir, ...(canLead ? this.helpers.folders(sessionId) : [])],
        resumeId,
        outboxDir,
        runDir,
        title: session.title,
        model: model || null,
        effort: effort || null,
        readOnly,
        approval: readOnly ? null : { url: this.approvalUrl(), secret, mcpScript: this.mcpScript },
        mainChat: main ? { url: this.chatsUrl(), mcpScript: this.chatsScript } : null,
        helpers: canLead ? { url: this.helpersUrl(), secret, mcpScript: this.helpersScript } : null,
        requestApproval: readOnly ? async () => ({ allow: false }) : (request) => this.approvals.request({ ...request, secret }),
        onEvent,
      });
    } catch (err) {
      onEvent({ type: 'error', message: err.message });
      live.handle = { cancel() {}, done: Promise.resolve({ code: -1, stderr: '' }) };
    }

    const finish = ({ code, stderr = '', cancelled }) => {
      clearTimeout(saveTimer);
      if (this.active.get(sessionId) !== live) return;
      const failed = Boolean(errorMsg) || isError || (code !== 0 && !resultSeen);
      turn.status = cancelled || live.cancelled ? 'cancelled' : failed ? 'error' : 'done';
      turn.text = resultText ?? lastText ?? '';
      if (turn.status === 'error' && !turn.text) {
        turn.text = errorMsg || stderr.trim().split('\n').slice(-5).join('\n') || `Agent exited with code ${code}`;
      }
      if (turn.status === 'cancelled' && !turn.text) turn.text = 'Stopped.';
      try {
        turn.images = this.store.collectOutbox(sessionId, turn.id);
        turn.modelFiles = this.store.collectOutbox(sessionId, turn.id, (name) => /\.(stl|glb)$/i.test(name));
        const videoFiles = this.store.collectOutbox(sessionId, turn.id, (name) => VIDEO_PATTERN.test(name));
        if (videoFiles.length) turn.videoFiles = videoFiles;
      } catch (error) {
        turn.log.push({ type: 'error', message: 'Some reply files could not be collected.', ts: Date.now() });
        console.error(`Could not collect files for Sketchpad session ${sessionId}:`, error);
      }
      if (turn.status === 'done') {
        const problem = this.#bookCheckIn(session, turn);
        if (problem) {
          turn.log.push({ type: 'error', message: problem, ts: Date.now() });
          turn.text = [turn.text, `_${problem}_`].filter(Boolean).join('\n\n');
        }
        if (turn.agent === 'antigravity' && !turn.text.trim() && !turn.images.length && !turn.modelFiles?.length
            && session.checkIn?.turnId !== turn.id) {
          turn.status = 'error';
          turn.text = 'Antigravity ended without a reply. Check its steps before retrying.';
        }
      }
      turn.finishedAt = Date.now();
      this.approvals.unregisterRun(secret);
      try {
        fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
      } catch (error) {
        console.error(`Could not clean the approval files for Sketchpad session ${sessionId}:`, error);
      }

      // Keep the finished reply until it is durable. Block new turns while it saves.
      const persist = () => {
        try {
          this.store.saveSession(session);
        } catch (error) {
          if (!live.saveRetry) console.error(`Could not save completed Sketchpad session ${sessionId}; retrying:`, error);
          live.saveRetry = setTimeout(persist, FINAL_SAVE_RETRY_MS);
          live.saveRetry.unref();
          return;
        }
        this.active.delete(sessionId);
        this.#armCheckIn(session);
        this.emit('session', session);
        if (turn.status === 'done' || turn.status === 'cancelled') this.#startQueued(sessionId);
      };
      persist();
    };
    live.handle.done.then(finish, (error) => {
      onEvent({ type: 'error', message: error.message });
      finish({ code: -1 });
    });

    return { session, userTurn, turn };
  }

  /** Add a message to send when the agent is next free. Starts it now if the agent is already free. */
  enqueue(sessionId, { text = '', imageBuffer = null, attachments = [], model = '', effort = '', goal = false, viaMain = false, viaLead = false }) {
    const session = this.load(sessionId);
    if (!session) throw new HttpError(404, 'No such session');
    if (!text.trim() && !imageBuffer && !attachments.length) throw new HttpError(400, 'Queue an instruction, a file, or both');
    if (goal && !text.trim()) throw new HttpError(400, 'Describe the goal');
    if (!this.isRunning(sessionId) && !session.queue?.length) {
      this.submit(sessionId, { text, imageBuffer, attachments, model, effort, goal, viaMain, viaLead });
      return { started: true };
    }
    const files = attachments.map((item) => ({ name: item.name, file: this.store.saveUpload(sessionId, item) }));
    const image = imageBuffer ? this.store.saveImage(sessionId, imageBuffer, '.png', 'sketch') : null;
    session.queue = [...(session.queue ?? []), { id: newId(), text, files, model, effort, ...(image && { image }), ...(goal && { goal: true }),
      ...(viaMain && { viaMain: true }), ...(viaLead && { viaLead: true }), createdAt: Date.now() }];
    this.save(session, { touch: false });
    // Idle with messages held back (an earlier run failed): send in order, oldest first.
    if (!this.isRunning(sessionId)) {
      this.#startQueued(sessionId);
      return { started: true, queue: this.load(sessionId).queue };
    }
    return { started: false, queue: session.queue };
  }

  dequeue(sessionId, queueId) {
    const session = this.load(sessionId);
    const before = session?.queue ?? [];
    if (!before.some((item) => item.id === queueId)) return false;
    session.queue = before.filter((item) => item.id !== queueId);
    this.save(session, { touch: false });
    return true;
  }

  /**
   * Called when a run finishes or is stopped. Failed runs keep their queue for the user to review.
   * submit() takes the message off the queue in the same save that adds its turn, so a failure
   * on the way leaves it queued.
   */
  #startQueued(sessionId) {
    if (this.isRunning(sessionId)) return;
    let session;
    try {
      session = this.store.getSession(sessionId);
      const next = session?.queue?.[0];
      if (!next) return;
      this.submit(sessionId, { text: next.text, savedImage: next.image, savedFiles: next.files, model: next.model, effort: next.effort, goal: Boolean(next.goal),
        viaMain: Boolean(next.viaMain), viaLead: Boolean(next.viaLead), queueId: next.id });
    } catch (error) {
      console.error(`Could not start queued message for Sketchpad session ${sessionId}:`, error);
      if (error instanceof HttpError) this.emit('session', session);
      // Anything else is most likely a locked file. Try again rather than stranding the message.
      else setTimeout(() => this.#startQueued(sessionId), FINAL_SAVE_RETRY_MS).unref();
    }
  }

  cancel(sessionId) {
    const live = this.active.get(sessionId);
    if (!live || live.saveRetry) return false;
    live.cancelled = true;
    live.handle?.cancel();
    return true;
  }

  delete(sessionId) {
    this.cancel(sessionId);
    this.store.deleteSession(sessionId);
    this.#clearContinuationTimer(sessionId);
    this.#clearCheckInTimer(sessionId);
    const live = this.active.get(sessionId);
    if (!live) return;
    clearTimeout(live.saveRetry);
    this.active.delete(sessionId);
    this.approvals.unregisterRun(live.secret);
  }

  /** Resolves once the session has no run going (for tests and shutdown). */
  async idle(sessionId) {
    while (this.active.has(sessionId)) await new Promise((r) => setTimeout(r, 20));
  }
}
