/**
 * Scheduled tasks: one instruction to run later, once or on chosen days. An explorer agent
 * plans it first in a read-only chat and ends its reply with a PLAN_FENCE block.
 *
 * when: { type: 'once', at: ms } or { type: 'recurring', time: 'HH:MM', days: [0..6] } (0 = Sunday),
 * with the time read on the PC's clock.
 */
export const PLAN_FENCE = 'schedule-plan';
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAYS = [1, 2, 3, 4, 5];
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MAX_PLAN = 12_000;
export const MAX_ANSWER = 2000;
const MAX_AHEAD_MS = 366 * 24 * 60 * 60_000;
const MAX_QUESTIONS = 8;
const MAX_NEEDS = 10;
const MAX_LINE = 1000;

/** Validate a requested time. Returns { when } or { error }. */
export function parseWhen(value, now = Date.now()) {
  if (value?.type === 'once') {
    if (!Number.isSafeInteger(value.at) || value.at <= now) return { error: 'Choose a time in the future' };
    if (value.at > now + MAX_AHEAD_MS) return { error: 'Choose a time within a year' };
    return { when: { type: 'once', at: value.at } };
  }
  if (value?.type === 'recurring') {
    if (typeof value.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)) return { error: 'Choose a time of day' };
    const days = Array.isArray(value.days) ? [...new Set(value.days)].sort((a, b) => a - b) : [];
    if (!days.length || !days.every((day) => EVERY_DAY.includes(day))) return { error: 'Choose at least one day' };
    return { when: { type: 'recurring', time: value.time, days } };
  }
  return { error: 'Choose when to run it' };
}

/** The first time after `after`, or null when there is none. Local time, so it keeps its hour across daylight saving. */
export function nextRun(when, after) {
  if (when.type === 'once') return when.at > after ? when.at : null;
  const [hours, minutes] = when.time.split(':').map(Number);
  const start = new Date(after);
  for (let offset = 0; offset <= 7; offset++) {
    const at = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, hours, minutes);
    if (at.getTime() > after && when.days.includes(at.getDay())) return at.getTime();
  }
  return null;
}

export const formatTime = (ms) => new Date(ms).toLocaleString(undefined, {
  weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});

/** "Weekdays at 6:00 am", "Mon, Thu at 6:00 am" or "Once, Tue, 29 Dec, 6:00 am". */
export function describeWhen(when) {
  if (when.type === 'once') return `Once, ${formatTime(when.at)}`;
  const [hours, minutes] = when.time.split(':').map(Number);
  const time = new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const same = (days) => days.length === when.days.length && days.every((day) => when.days.includes(day));
  const days = same(EVERY_DAY) ? 'Every day' : same(WEEKDAYS) ? 'Weekdays' : when.days.map((day) => DAY_NAMES[day]).join(', ');
  return `${days} at ${time}`;
}

const line = (value) => (typeof value === 'string' ? value.trim().slice(0, MAX_LINE) : '');

/**
 * Read the explorer's reply. Returns { plan, questions: [{ question, assumption }], needs, intro }, or null
 * when it has no usable block. `intro` is the reply without the block.
 */
export function parsePlan(reply) {
  const text = String(reply ?? '');
  // The plan is JSON, so a code fence inside it sits mid-line and can't close the block early.
  const pattern = new RegExp(`^[ \\t]*\`\`\`${PLAN_FENCE}[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n[ \\t]*\`\`\`[ \\t]*$`, 'gm');
  for (const block of [...text.matchAll(pattern)].reverse()) {
    let value;
    try { value = JSON.parse(block[1]); } catch { continue; }
    const plan = typeof value?.plan === 'string' ? value.plan.trim().slice(0, MAX_PLAN) : '';
    if (!plan) continue;
    const questions = (Array.isArray(value.questions) ? value.questions : [])
      .map((q) => ({ question: line(q?.question), assumption: line(q?.assumption) }))
      .filter((q) => q.question).slice(0, MAX_QUESTIONS);
    const needs = (Array.isArray(value.needs) ? value.needs : []).map(line).filter(Boolean).slice(0, MAX_NEEDS);
    return { plan, questions, needs, intro: (text.slice(0, block.index) + text.slice(block.index + block[0].length)).trim() };
  }
  return null;
}

/** The plan as the user reads it in the planning chat, instead of the raw block. */
export function planMarkdown({ intro = '', plan, questions, needs }) {
  const parts = [intro, `**Plan**\n\n${plan}`];
  if (questions.length) {
    const items = questions.map((q, i) => `${i + 1}. ${q.question}${q.assumption ? `\n   If you don't answer: ${q.assumption}` : ''}`);
    parts.push(`**Questions** (the run goes ahead either way)\n\n${items.join('\n')}`);
  }
  if (needs.length) parts.push(`**May ask for your OK while it runs**\n\n${needs.map((n) => `- ${n}`).join('\n')}`);
  return parts.filter(Boolean).join('\n\n');
}

/** Questions still worth the user's attention: not answered, not waved through, and not already used by a run. */
export function openQuestions(schedule) {
  const { plan } = schedule;
  if (schedule.endedAt || plan.accepted || plan.usedAt) return 0;
  return plan.questions.filter((q) => !q.answer).length;
}
