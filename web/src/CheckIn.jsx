import { useState } from 'react';
import { api } from './api.js';
import { describeUntil } from '../../shared/check-in.js';

const when = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** The check-in the agent booked for this chat, with ways to cancel it or send it now. */
export default function CheckIn({ sessionId, checkIn, running = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = (suffix, method) => async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/api/sessions/${sessionId}/check-in/${checkIn.id}${suffix}`, { method });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="check-in" role="status">
      {checkIn.error
        ? <p className="error" role="alert">Check-in failed: {checkIn.error}</p>
        : <p><b>{checkIn.until
          ? `Agent checks back when ${describeUntil(checkIn.until)}, by ${when(checkIn.runAt)} at the latest`
          : `Agent checks back ${when(checkIn.runAt)}`}</b>: {checkIn.note}</p>}
      <div className="check-in-actions">
        <button type="button" className="btn small" disabled={busy} onClick={act('', 'DELETE')}>{checkIn.error ? 'Dismiss' : 'Cancel check-in'}</button>
        {!checkIn.error && <button type="button" className="btn small" disabled={busy || running} onClick={act('/send', 'POST')}
          title={running ? 'Wait for the current reply to finish' : undefined}>Check in now</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
