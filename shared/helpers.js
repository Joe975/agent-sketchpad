/** Helper chats: chats another chat (the lead) started for the user. Used by the server and the web app. */

export const MAX_ACTIVE_HELPERS = 5;
/** Times Sketchpad may wake a lead with results before the user has to write in that chat again. */
export const MAX_WAKES = 20;

/** Sketchpad sent this message by itself, so it carries no new request from the user. */
export const isAutomatic = (turn) => Boolean(turn?.helperReport || turn?.checkIn);

/**
 * Why finished helpers' results are not sent to this lead now, or null when they can be.
 * Each reason ends with the user's next message there.
 */
export function heldReason(session) {
  const status = session.turns.at(-1)?.status;
  if (status === 'error') return 'failed';
  if (status === 'cancelled') return 'stopped';
  let wakes = 0;
  for (const turn of session.turns) {
    if (turn.role !== 'user') continue;
    if (turn.helperReport) wakes += 1;
    else if (!isAutomatic(turn)) wakes = 0;
  }
  return wakes >= MAX_WAKES ? 'limit' : null;
}

/** Put each helper under its lead when both are in the list. Returns [{ session, helpers }] in list order. */
export function groupByLead(sessions) {
  const ids = new Set(sessions.map((s) => s.id));
  const isNested = (s) => Boolean(s.leadId && s.leadId !== s.id && ids.has(s.leadId));
  const byLead = new Map();
  for (const s of sessions) if (isNested(s)) byLead.set(s.leadId, [...(byLead.get(s.leadId) ?? []), s]);
  return sessions.filter((s) => !isNested(s)).map((session) => ({ session, helpers: byLead.get(session.id) ?? [] }));
}

/** A helper's state, from its summary and whether it waits for a permission answer. */
export function helperState(summary, asking = false) {
  if (asking) return 'asking';
  if (summary.running) return 'working';
  if (summary.continuesAt || summary.checkInAt) return 'waiting';
  return { error: 'failed', cancelled: 'stopped', interrupted: 'interrupted' }[summary.lastStatus] ?? 'finished';
}
