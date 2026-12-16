const USAGE_LIMIT = /\b(?:hit your .{0,40}limit|usage (?:limit|quota)|rate limit|quota (?:exceeded|exhausted)|resource_exhausted|too many requests)\b/i;

export function continuationTurn(session) {
  const turn = session.turns.at(-1);
  if (turn?.status !== 'error' || turn.agent !== session.agent || turn.projectId !== session.projectId
    || !session.agentSessions?.[`${session.agent}:${session.projectId}`]) return null;
  return limitMessage(turn) ? turn : null;
}

function limitMessage(turn) {
  return [turn.text, ...(turn.log ?? []).filter((event) => event.type === 'error' || event.type === 'result')
    .map((event) => event.message ?? event.text)].find((message) => USAGE_LIMIT.test(message ?? ''));
}

// Claude reports a local clock time and an IANA time zone. Use the date of the
// failed turn so reopening an old chat doesn't move its reset into the future.
export function suggestedReset(turn) {
  const match = limitMessage(turn)?.match(/\bresets(?: at)?\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\s*\(([^)]+)\)/i);
  if (!match || +match[1] < 1 || +match[1] > 12) return null;
  let clock;
  try {
    clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: match[4], year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    });
  } catch {
    return null;
  }
  const wallTime = (ms) => {
    const parts = Object.fromEntries(clock.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
  const report = turn.finishedAt ?? turn.createdAt;
  if (!Number.isFinite(report)) return null;
  const minute = 60_000;
  const day = 1440 * minute;
  const reportWall = wallTime(report);
  const hour = +match[1] % 12 + (match[3].toLowerCase() === 'pm' ? 12 : 0);
  let resetWall = Math.floor(reportWall / day) * day + (hour * 60 + Number(match[2] ?? 0)) * minute;
  if (resetWall < reportWall) resetWall += day;
  const estimate = report + (resetWall - reportWall) - report % minute;
  const reset = estimate + resetWall - wallTime(estimate);
  return wallTime(reset) === resetWall ? reset : null;
}
