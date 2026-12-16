import { useState } from 'react';
import { suggestedReset } from '../../shared/continuation.js';
import { api } from './api.js';

function localInputValue(ms) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export default function Continuation({ sessionId, turn, scheduled }) {
  const [editing, setEditing] = useState(false);
  const [time, setTime] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const url = `/api/sessions/${sessionId}/continuation`;

  const edit = () => {
    const reset = suggestedReset(turn);
    const resumeAt = reset === null ? null : reset + 2 * 60_000;
    setTime(resumeAt !== null && resumeAt > Date.now() ? localInputValue(resumeAt) : '');
    setError('');
    setEditing(true);
  };

  const update = async (event, remove = false) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (remove) await api(`${url}/${scheduled.id}`, { method: 'DELETE' });
      else await api(url, { method: 'POST', body: { turnId: turn.id, runAt: new Date(time).getTime() } });
      setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="continuation">
      {scheduled?.error && <p className="error" role="alert">{scheduled.error}</p>}
      {scheduled && !scheduled.error ? (
        <div className="continuation-actions">
          <span role="status">Continuing {new Date(scheduled.runAt).toLocaleString([], {
            weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
          })}</span>
          <button type="button" className="btn small" disabled={busy} onClick={(event) => update(event, true)}>Cancel schedule</button>
        </div>
      ) : editing ? (
        <form className="continuation-actions" onSubmit={update}>
          <label>Send “Continue” at (local time)
            <input type="datetime-local" value={time} onChange={(event) => setTime(event.target.value)} required disabled={busy} />
          </label>
          <button type="submit" className="btn small primary" disabled={busy || !time}>Schedule</button>
          <button type="button" className="btn small" disabled={busy} onClick={() => { setEditing(false); setError(''); }}>Close</button>
        </form>
      ) : (
        <button type="button" className="btn small" disabled={busy} onClick={edit}>Schedule continue</button>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
