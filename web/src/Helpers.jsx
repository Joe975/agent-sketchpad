import { useState } from 'react';
import { api } from './api.js';
import { heldReason, helperState } from '../../shared/helpers.js';
import './helpers.css';

const STATE = {
  asking: 'needs your OK', working: 'working', waiting: 'waiting', finished: 'finished', failed: 'failed', stopped: 'stopped', interrupted: 'cut off by a restart',
};
const HELD = {
  failed: 'Results wait here because the last reply failed. They go when you next write in this chat.',
  stopped: 'Results wait here because you stopped this chat. They go when you next write in it.',
  limit: 'Results wait here because helpers have woken this chat many times in a row. They go when you next write in it.',
};

const stateOf = (helper, approvals) => helperState(helper, approvals.some((a) => a.sessionId === helper.id));

/** Counts in the order that matters: what needs the user, then what is moving. */
function summary(states) {
  return Object.keys(STATE).map((state) => [state, states.filter((s) => s === state).length]).filter(([, n]) => n).map(([state, n]) => `${n} ${STATE[state]}`).join(', ');
}

/** Above a chat: the helpers it started, or the chat that started this one. */
export function HelperStrip({ session, sessions, approvals, agentLabels, onOpenChat, onError }) {
  const [open, setOpen] = useState(false); // the conversation needs the room
  const own = sessions.find((s) => s.id === session.id);
  const lead = sessions.find((s) => s.id === (session.lead?.id ?? own?.leadId));
  if (lead) {
    return (
      <div className="helper-strip">
        <button type="button" className="btn small helper-lead" onClick={() => onOpenChat(lead.id)}>Helper of {lead.title}</button>
        {session.worktree && <small className="helper-branch">Own copy on {session.worktree.branch}</small>}
      </div>
    );
  }
  const helpers = sessions.filter((s) => s.leadId === session.id).sort((a, b) => a.createdAt - b.createdAt);
  if (!helpers.length) return null;
  const states = helpers.map((h) => stateOf(h, approvals));
  const held = !session.running && heldReason(session);
  const stop = (id) => api(`/api/sessions/${id}/cancel`, { method: 'POST' }).catch((error) => onError(error.message));
  return (
    <div className="helper-strip">
      <button type="button" className="helper-summary" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <b>Helpers</b> <span>{summary(states)}</span>
      </button>
      {open && <ul className="helper-list" aria-label="Helpers">
        {helpers.map((helper, i) => (
          <li key={helper.id}>
            <button type="button" className="helper-item" onClick={() => onOpenChat(helper.id)}>
              <b>{helper.title}</b>
              <small>{agentLabels[helper.agent] ?? helper.agent} · <span className={`helper-state helper-${states[i]}`}>{STATE[states[i]]}</span></small>
            </button>
            {helper.running && <button type="button" className="btn small" aria-label={`Stop ${helper.title}`} onClick={() => stop(helper.id)}>Stop</button>}
          </li>
        ))}
      </ul>}
      {held && helpers.some((h, i) => !h.leadHeard && !['asking', 'working', 'waiting'].includes(states[i])) && <p className="helper-held">{HELD[held]}</p>}
    </div>
  );
}
