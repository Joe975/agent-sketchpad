/** Helpers for the project page's Repeat option. Times are local to the tablet. */

const pad = (n) => String(n).padStart(2, '0');

/** A Date as the value of an <input type="datetime-local">. */
export function toLocalInput(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Default end time: four hours from now, on the next quarter hour. */
export function defaultUntil(now = new Date()) {
  const date = new Date(now.getTime() + 4 * 60 * 60_000);
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
  return toLocalInput(date);
}

export function intervalLabel(minutes) {
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
}

const time = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** One line about where a repeat is up to. */
export function repeatStatus(repeat, now = Date.now()) {
  const runs = `${repeat.sessionIds.length} run${repeat.sessionIds.length === 1 ? '' : 's'}`;
  if (repeat.endedAt) {
    const why = { done: 'the agent marked it done', stopped: 'stopped', finished: 'reached the end time' }[repeat.endReason] ?? 'ended';
    return `Ended after ${runs}: ${why}`;
  }
  const next = repeat.nextAt && repeat.nextAt < repeat.until
    ? (repeat.nextAt <= now ? 'next run when the last one finishes' : `next run ${time(repeat.nextAt)} or later`)
    : 'no more runs';
  return `Every ${intervalLabel(repeat.everyMinutes)} until ${time(repeat.until)} · ${runs} · ${next}`;
}
