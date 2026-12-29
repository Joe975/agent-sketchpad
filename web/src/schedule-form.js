/** Helpers for the scheduled task form and cards. */
import { toLocalInput } from './repeat-form.js';
import { EVERY_DAY, WEEKDAYS, describeWhen, formatTime } from '../../shared/schedule.js';

const sameDays = (a, b) => a.length === b.length && a.every((day) => b.includes(day));

/** A new form: six the next morning, or every day at six. */
export function defaultTiming(now = new Date()) {
  const at = new Date(now);
  at.setHours(6, 0, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return { at: toLocalInput(at), time: '06:00', repeat: 'daily', days: WEEKDAYS };
}

/** The form's fields as the `when` the server takes. */
export function whenFrom(type, { at, time, repeat, days }) {
  if (type === 'once') return { type, at: new Date(at).getTime() };
  return { type, time, days: repeat === 'daily' ? EVERY_DAY : repeat === 'weekdays' ? WEEKDAYS : days };
}

/** A saved `when` as form fields, for editing. */
export function timingFrom(when, now = new Date()) {
  const blank = defaultTiming(now);
  if (when.type === 'once') return when.at > now.getTime() ? { ...blank, at: toLocalInput(new Date(when.at)) } : blank;
  const repeat = sameDays(when.days, EVERY_DAY) ? 'daily' : sameDays(when.days, WEEKDAYS) ? 'weekdays' : 'chosen';
  return { ...blank, time: when.time, repeat, days: when.days };
}

export const timingReady = (type, { at, repeat, days, time }) => (type === 'once' ? Boolean(at) : Boolean(time) && (repeat !== 'chosen' || days.length > 0));

const RUN_STATUS = { running: 'working now', done: 'done', error: 'failed', cancelled: 'stopped', interrupted: 'interrupted', deleted: 'chat deleted' };

export function lastRunLabel({ status, startedAt, waiting }) {
  return `${formatTime(startedAt)}: ${status === 'done' && waiting ? 'waiting on its check-in' : RUN_STATUS[status] ?? status}`;
}

/** One line about when a task runs. */
export function scheduleStatus(schedule, now = Date.now()) {
  if (schedule.endedAt) return `Ran ${lastRunLabel(schedule.lastRun)}`;
  const due = schedule.nextAt <= now
    ? (schedule.plan.status === 'exploring' ? 'due now, starts once the explorer finishes' : schedule.lastRun?.waiting ? 'due now, waiting for the last run to finish' : 'due now')
    : schedule.when.type === 'recurring' ? `next ${formatTime(schedule.nextAt)}` : '';
  return [describeWhen(schedule.when), due].filter(Boolean).join(' · ');
}
