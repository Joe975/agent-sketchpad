import fs from 'node:fs';
import { HttpError } from './runs.js';

/** What the main chat and a lead chat both need to act on other chats. */

const EXCERPT = 240;
export const MAX_TEXT = 8000;

export const when = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Both ends of a long text: the result usually leads and a question usually closes. */
export function excerpt(text, size = EXCERPT) {
  const clean = String(text ?? '').trim().replace(/\s+/g, ' ');
  return clean.length <= size * 2 ? clean : `${clean.slice(0, size)} [...] ${clean.slice(-size)}`;
}

/** A message in full, or both ends of a very long one, keeping its line breaks. */
export function excerptLong(value, size = 3000) {
  const clean = String(value ?? '').trim() || '(no text)';
  return clean.length <= size * 2 ? clean : `${clean.slice(0, size)}\n[...]\n${clean.slice(-size)}`;
}

export function requireText(value, name, max = MAX_TEXT) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean || clean.length > max) throw new HttpError(400, `${name} must be 1 to ${max} characters`);
  return clean;
}

/** Nothing more will happen in this chat by itself. */
export function isSettled(runs, session) {
  if (runs.isRunning(session.id)) return false;
  if (session.continuation && !session.continuation.error) return false;
  if (['error', 'interrupted'].includes(session.turns.at(-1)?.status)) return true;
  return !session.queue?.length && !(session.checkIn && !session.checkIn.error);
}

export function chatState(runs, approvals, session) {
  const asking = approvals.pending().find((a) => a.sessionId === session.id);
  if (asking) return `waiting for the user to allow ${asking.app ?? asking.toolName}`;
  if (runs.isRunning(session.id)) return `working since ${when(session.turns.at(-1).createdAt)}`;
  if (session.checkIn && !session.checkIn.error) return `checks back by ${when(session.checkIn.runAt)}: ${excerpt(session.checkIn.note, 100)}`;
  if (session.continuation && !session.continuation.error) return `hit a usage limit, continues ${when(session.continuation.runAt)}`;
  return { done: 'done', error: 'failed', cancelled: 'stopped by the user', interrupted: 'cut off by a server restart' }[session.turns.at(-1)?.status] ?? 'nothing sent yet';
}

/** The last messages of a chat as text for an agent. */
export function transcript(session, messages = 4) {
  const count = Math.min(20, Math.max(1, Math.trunc(Number(messages)) || 4));
  const from = (t) => (t.role === 'agent' ? `Agent (${t.agent}, ${t.status})` : t.viaLead ? 'Lead chat' : 'The user');
  return session.turns.slice(-count).map((t) => `--- ${from(t)}, ${when(t.createdAt)}\n${excerptLong(t.text)}`);
}

/** The model and effort of the chat's last reply. */
export function lastChoice(session) {
  const last = session.turns.findLast((t) => t.role === 'agent' && t.agent === session.agent);
  return { model: last?.model ?? '', effort: last?.effort ?? '' };
}

/** The agent's own running turn, for adding chat links and suggestions to it. meta is from Approvals.registerRun. */
export function currentTurn(runs, meta) {
  const session = runs.load(meta.sessionId);
  return { session, turn: session.turns.find((t) => t.id === meta.turnId) };
}

/** Remember what this turn did to another chat, so the reply can link to it. */
export function recordChat(runs, meta, chatId, action) {
  const { session, turn } = currentTurn(runs, meta);
  const chat = runs.load(chatId);
  turn.chats = [...(turn.chats ?? []).filter((c) => c.id !== chatId), { id: chatId, title: chat.title, projectId: chat.projectId, action }];
  runs.save(session, { touch: false });
}

/**
 * The named attachments of the message this turn answers. Names are only matched against that
 * message's own sketch and files, so nothing else can be passed on, whatever the agent asks for.
 */
export function attachedFiles(runs, meta, names = []) {
  if (!Array.isArray(names)) throw new HttpError(400, 'attach must be a list of names');
  const { session, turn } = currentTurn(runs, meta);
  const { images = [], files = [] } = session.turns[session.turns.indexOf(turn) - 1];
  const known = [...(images.length ? ['sketch'] : []), ...files.map((f) => f.name)];
  if (!names.every((name) => known.includes(name))) {
    throw new HttpError(400, known.length ? `The attachments of this message are: ${known.join(', ')}` : 'This message has no attachments');
  }
  const own = (file) => runs.store.filePath(session.id, file);
  return {
    sketch: names.includes('sketch') && images.length ? own(images[0]) : null,
    files: files.filter((f) => names.includes(f.name)).map((f) => ({ name: f.name, path: own(f.file) })),
  };
}

/** Copies, because each chat owns its files. */
export async function copyAttached(uploads, { sketch = null, files = [] } = {}) {
  return {
    imageBuffer: sketch && await fs.promises.readFile(sketch),
    attachments: await Promise.all(files.map(async (f) => ({ name: f.name, source: await uploads.copy(f.path) }))),
  };
}
