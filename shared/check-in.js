/**
 * Agent-booked check-ins. An agent that leaves work running saves CHECK_IN_FILE in its
 * outbox; Sketchpad sends the note back to the same chat after the given minutes.
 * With `until`, Sketchpad sends it as soon as the watched process exits, the watched file
 * contains a marker, or the file goes quiet; `minutes` is then the latest time.
 */
export const CHECK_IN_FILE = 'check-in.json';
export const MIN_CHECK_IN_MINUTES = 2;
export const MAX_CHECK_IN_MINUTES = 720;
export const MAX_CHECK_INS_PER_DAY = 12;
export const DEFAULT_QUIET_MINUTES = 20;
const DAY_MS = 24 * 60 * 60_000;
const MAX_NOTE = 2000;
const MAX_MARKER = 200;
const ABSOLUTE_PATH = /^([a-zA-Z]:[\\/]|[\\/])/;

/** Validate the optional `until` block. Returns { until } or { error }. */
function parseUntil(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return { error: 'until must be an object' };
  const until = {};
  if (value.pid !== undefined) {
    const pid = Number(value.pid);
    if (!Number.isSafeInteger(pid) || pid <= 0) return { error: 'until.pid must be a process ID' };
    until.pid = pid;
  }
  if (value.file !== undefined) {
    if (typeof value.file !== 'string' || !ABSOLUTE_PATH.test(value.file.trim())) return { error: 'until.file must be an absolute path' };
    until.file = value.file.trim();
  }
  if (value.contains !== undefined) {
    if (typeof value.contains !== 'string' || !value.contains || value.contains.length > MAX_MARKER) {
      return { error: `until.contains must be text of 1 to ${MAX_MARKER} characters` };
    }
    if (!until.file) return { error: 'until.contains needs until.file' };
    until.contains = value.contains;
  }
  if (value.quietMinutes !== undefined && !until.file) return { error: 'until.quietMinutes needs until.file' };
  if (until.file) {
    const quiet = value.quietMinutes === undefined ? DEFAULT_QUIET_MINUTES : Number(value.quietMinutes);
    if (!Number.isFinite(quiet) || (quiet !== 0 && (quiet < MIN_CHECK_IN_MINUTES || quiet > MAX_CHECK_IN_MINUTES))) {
      return { error: `until.quietMinutes must be 0 (off) or ${MIN_CHECK_IN_MINUTES} to ${MAX_CHECK_IN_MINUTES}` };
    }
    until.quietMinutes = Math.round(quiet);
  }
  if (!until.pid && !until.file) return { error: 'until needs a pid or a file' };
  return { until };
}

/** Parse the agent's file contents. Returns { minutes, note, until? } or { error }. */
export function parseCheckIn(raw) {
  let value;
  try {
    value = JSON.parse(String(raw).replace(/^﻿/, ''));
  } catch {
    return { error: `${CHECK_IN_FILE} is not valid JSON` };
  }
  const minutes = Number(value?.minutes);
  const note = typeof value?.note === 'string' ? value.note.trim() : '';
  if (!Number.isFinite(minutes) || minutes < MIN_CHECK_IN_MINUTES || minutes > MAX_CHECK_IN_MINUTES) {
    return { error: `minutes must be between ${MIN_CHECK_IN_MINUTES} and ${MAX_CHECK_IN_MINUTES}` };
  }
  if (!note) return { error: 'note is empty' };
  const { until, error } = parseUntil(value.until);
  if (error) return { error };
  const result = { minutes: Math.round(minutes), note: note.slice(0, MAX_NOTE) };
  if (until) result.until = until;
  return result;
}

const fileName = (file) => file.split(/[\\/]/).pop();

/** What a check-in is waiting for, for the tablet: "process 41868 exits or agent.jsonl contains ...". */
export function describeUntil(until) {
  if (!until) return '';
  const parts = [];
  if (until.pid) parts.push(`process ${until.pid} exits`);
  if (until.file && until.contains) parts.push(`${fileName(until.file)} contains ${until.contains}`);
  if (until.file && until.quietMinutes) parts.push(`${fileName(until.file)} goes ${until.quietMinutes} min without changes`);
  if (until.file && !until.contains && !until.quietMinutes) parts.push(`${fileName(until.file)} appears`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}` : parts[0];
}

/** Check-ins that already ran in this chat during the last 24 hours. */
export function recentCheckIns(session, now) {
  return session.turns.filter((t) => t.role === 'user' && t.checkIn && t.createdAt > now - DAY_MS).length;
}
