import { useMemo, useState } from 'react';
import { api } from './api.js';
import { markdown } from './safe-markdown.js';
import { DAY_NAMES, EVERY_DAY, MAX_ANSWER, MAX_PLAN, openQuestions } from '../../shared/schedule.js';
import { lastRunLabel, scheduleStatus, timingFrom, timingReady, whenFrom } from './schedule-form.js';
import './schedules.css';

const path = (schedule, suffix = '') => `/api/schedules/${encodeURIComponent(schedule.id)}${suffix}`;

/** Date and time for a one-off, or days and a time for a recurring task. */
export function TimingFields({ type, timing, onChange, disabled }) {
  const set = (changes) => onChange({ ...timing, ...changes });
  if (type === 'once') {
    return <label>At
      <input type="datetime-local" aria-label="Run at" value={timing.at} disabled={disabled} required onChange={(event) => set({ at: event.target.value })} />
    </label>;
  }
  return <>
    <label>Days
      <select aria-label="Days" value={timing.repeat} disabled={disabled} onChange={(event) => set({ repeat: event.target.value })}>
        <option value="daily">Every day</option>
        <option value="weekdays">Weekdays</option>
        <option value="chosen">Chosen days</option>
      </select>
    </label>
    <label>At
      <input type="time" aria-label="Time of day" value={timing.time} disabled={disabled} required onChange={(event) => set({ time: event.target.value })} />
    </label>
    {timing.repeat === 'chosen' && <div className="schedule-days" role="group" aria-label="Chosen days">
      {[...EVERY_DAY.slice(1), 0].map((day) => (
        <button key={day} type="button" className="btn" aria-pressed={timing.days.includes(day)} disabled={disabled}
          onClick={() => set({ days: timing.days.includes(day) ? timing.days.filter((d) => d !== day) : [...timing.days, day] })}>{DAY_NAMES[day]}</button>
      ))}
    </div>}
  </>;
}

function EditTask({ schedule, act, busy, onDone }) {
  const [text, setText] = useState(schedule.text);
  const [type, setType] = useState(schedule.when.type);
  const [timing, setTiming] = useState(() => timingFrom(schedule.when));
  const original = useMemo(() => JSON.stringify([schedule.when.type, timingFrom(schedule.when)]), [schedule.when]);
  const changedText = text.trim() !== schedule.text;
  const changedTime = JSON.stringify([type, timing]) !== original;
  const save = async (event) => {
    event.preventDefault();
    const body = { ...(changedText && { text }), ...((changedTime || schedule.endedAt) && { when: whenFrom(type, timing) }) };
    if (await act(() => api(path(schedule), { method: 'PATCH', body }))) onDone();
  };
  return (
    <form className="schedule-edit" onSubmit={save}>
      <textarea aria-label="Instruction" rows={3} maxLength={8000} value={text} onChange={(event) => setText(event.target.value)} />
      <div className="schedule-fields">
        <label>Run
          <select aria-label="Run again" value={type} onChange={(event) => setType(event.target.value)}>
            <option value="once">Later, once</option>
            <option value="recurring">Recurring</option>
          </select>
        </label>
        <TimingFields type={type} timing={timing} onChange={setTiming} disabled={busy} />
      </div>
      {changedText && <p className="muted">The explorer will plan it again, and your answers and plan edits start over.</p>}
      <div className="schedule-actions">
        <button type="submit" className="btn primary" disabled={busy || !text.trim() || !timingReady(type, timing) || !(changedText || changedTime || schedule.endedAt)}>Save task</button>
        <button type="button" className="btn" onClick={onDone}>Close</button>
      </div>
    </form>
  );
}

function Questions({ schedule, act, busy }) {
  const { plan } = schedule;
  const [drafts, setDrafts] = useState({});
  const value = (q) => drafts[q.id] ?? q.answer ?? '';
  const changed = plan.questions.filter((q) => value(q).trim() !== (q.answer ?? ''));
  const open = openQuestions(schedule);
  const save = async (event) => {
    event.preventDefault();
    const answers = Object.fromEntries(changed.map((q) => [q.id, value(q)]));
    if (await act(() => api(path(schedule, '/plan'), { method: 'PATCH', body: { answers } }))) setDrafts({});
  };
  if (!plan.questions.length) return null;
  return (
    <form className="schedule-questions" onSubmit={save}>
      <h4>Questions <small>{open ? 'It runs either way' : plan.accepted ? 'Using the assumptions' : ''}</small></h4>
      {plan.questions.map((q) => (
        <label key={q.id}>
          <span>{q.question}</span>
          {q.assumption && <small>If you don't answer: {q.assumption}</small>}
          <textarea rows={1} maxLength={MAX_ANSWER} placeholder="Your answer" value={value(q)}
            onChange={(event) => setDrafts((current) => ({ ...current, [q.id]: event.target.value }))} />
        </label>
      ))}
      <div className="schedule-actions">
        <button type="submit" className={`btn${changed.length ? ' primary' : ''}`} disabled={busy || !changed.length}>Save answers</button>
        {open > 0 && !changed.length && <button type="button" className="btn" disabled={busy}
          onClick={() => act(() => api(path(schedule, '/plan'), { method: 'PATCH', body: { accepted: true } }))}>Use the assumptions</button>}
      </div>
    </form>
  );
}

function Plan({ schedule, act, busy }) {
  const { plan } = schedule;
  const [draft, setDraft] = useState(null);
  const html = useMemo(() => markdown.parse(plan.text, { async: false }), [plan.text]);
  const save = async (event) => {
    event.preventDefault();
    if (await act(() => api(path(schedule, '/plan'), { method: 'PATCH', body: { text: draft } }))) setDraft(null);
  };
  if (plan.status === 'exploring') return <p className="schedule-note" role="status"><span className="spinner" /> The explorer is looking through the project.</p>;
  if (plan.status === 'failed') {
    return (
      <div className="schedule-note">
        <p role="alert">No plan: {plan.error}. {schedule.endedAt ? '' : 'The run is still booked and will plan for itself.'}</p>
        {!schedule.endedAt && <button type="button" className="btn" disabled={busy} onClick={() => act(() => api(path(schedule, '/replan'), { method: 'POST' }))}>Plan again</button>}
      </div>
    );
  }
  return (
    <details className="schedule-plan">
      <summary>Plan{plan.edited ? ' (edited by you)' : ''}</summary>
      {draft === null ? <>
        <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
        {!schedule.endedAt && <button type="button" className="btn" onClick={() => setDraft(plan.text)}>Edit plan</button>}
      </> : (
        <form onSubmit={save}>
          <textarea aria-label="Plan" rows={12} maxLength={MAX_PLAN} value={draft} onChange={(event) => setDraft(event.target.value)} />
          <div className="schedule-actions">
            <button type="submit" className="btn primary" disabled={busy || !draft.trim()}>Save plan</button>
            <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </form>
      )}
    </details>
  );
}

/** One scheduled task: when it runs, what the explorer planned and asked, and how the last run went. */
export function ScheduleCard({ schedule, projectName, agentLabels, onOpenRun, inChat = false }) {
  const { plan, lastRun } = schedule;
  const open = openQuestions(schedule);
  const [expanded, setExpanded] = useState(null); // null until the user taps it: open while there is something to answer
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown = expanded ?? (inChat || open > 0 || plan.status !== 'ready');
  const act = async (work) => {
    setBusy(true);
    setError('');
    setExpanded(true); // stay open after the last question is answered
    try {
      await work(); // the new list arrives over the live connection
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const title = schedule.text.split(/\r?\n/, 1)[0];
  const remove = () => {
    if (schedule.endedAt || window.confirm(`Cancel "${title}"? It won't run again.`)) act(() => api(path(schedule), { method: 'DELETE' }));
  };
  const planning = plan.status === 'exploring';
  const lastBusy = lastRun?.status === 'running' || lastRun?.waiting;
  return (
    <article className={`schedule-card${schedule.endedAt ? ' ended' : ''}`} aria-label={`Scheduled: ${title}`}>
      <button type="button" className="schedule-head" aria-expanded={shown} onClick={() => setExpanded(!shown)}>
        <span className="schedule-title">{title}</span>
        {open > 0 && <span className="schedule-open">{open} {open === 1 ? 'question' : 'questions'}</span>}
        <small>{[projectName, scheduleStatus(schedule), agentLabels[schedule.agent] ?? schedule.agent].filter(Boolean).join(' · ')}</small>
      </button>
      {schedule.error && <p role="alert">{schedule.error}. Trying again every 5 minutes.</p>}
      {shown && <div className="schedule-body">
        {schedule.text.includes('\n') && !editing && <p className="schedule-text">{schedule.text}</p>}
        {!schedule.endedAt && <Questions schedule={schedule} act={act} busy={busy} />}
        <Plan schedule={schedule} act={act} busy={busy} />
        {!inChat && !schedule.endedAt && plan.needs.length > 0 && <div className="schedule-needs">
          <h4>May ask for your OK while it runs</h4>
          <ul>{plan.needs.map((need) => <li key={need}>{need}</li>)}</ul>
          <small>A request you don't answer within 10 minutes is denied.</small>
        </div>}
        {lastRun && !inChat && <div className="schedule-last">
          <h4>Last run <small>{lastRunLabel(lastRun)}</small></h4>
          {lastRun.text && <p>{lastRun.text}</p>}
          {lastRun.status !== 'deleted' && <button type="button" className="btn" onClick={() => onOpenRun(lastRun.sessionId)}>Open last run</button>}
        </div>}
        {editing && <EditTask schedule={schedule} act={act} busy={busy} onDone={() => setEditing(false)} />}
        <div className="schedule-actions">
          {!schedule.endedAt && <button type="button" className="btn" disabled={busy || planning || lastBusy}
            title={planning ? 'Wait for the explorer to finish' : lastBusy ? 'The last run is still working' : undefined}
            onClick={() => act(() => api(path(schedule, '/run'), { method: 'POST' }))}>Run now</button>}
          {!editing && <button type="button" className="btn" onClick={() => setEditing(true)}>{schedule.endedAt ? 'Run again later' : 'Edit task'}</button>}
          {!inChat && plan.sessionId && <button type="button" className="btn" onClick={() => onOpenRun(plan.sessionId)}>Planning chat</button>}
          <button type="button" className="btn schedule-remove" disabled={busy} onClick={remove}>{schedule.endedAt ? 'Remove' : 'Cancel task'}</button>
        </div>
      </div>}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

export function ScheduleList({ schedules, projectNames = null, agentLabels, onOpenRun }) {
  if (!schedules?.length) return null;
  return (
    <section className="schedule-list" aria-label="Scheduled tasks">
      <h3>Scheduled</h3>
      {schedules.map((schedule) => <ScheduleCard key={schedule.id} schedule={schedule} agentLabels={agentLabels} onOpenRun={onOpenRun}
        projectName={projectNames && (projectNames[schedule.projectId] ?? schedule.projectId)} />)}
    </section>
  );
}
