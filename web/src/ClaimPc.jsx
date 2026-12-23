import { useState } from 'react';
import { api } from './api.js';

const LENGTHS = [
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: 240, label: '4 hours' },
  { minutes: null, label: 'Until I release it' },
];
const clock = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const progress = (running) => running == null ? 'Lease revoked' : running ? 'Still running' : 'Stopped';

function Work({ items, status }) {
  return (
    <ul className="claim-work">
      {items.map((lease) => (
        <li key={lease.id}>
          <span><strong>{lease.resource}</strong> {lease.task ?? 'No task given'} <span className="claim-owner">({lease.owner ?? 'unknown owner'})</span></span>
          {status && <span className="claim-state" data-running={lease.running === true}>{progress(lease.running)}</span>}
        </li>
      ))}
    </ul>
  );
}

/** The user's claim on the PC: take it from the agents, add time, give it back. */
export default function ClaimPc({ claim, leases, onChange }) {
  const [choosing, setChoosing] = useState(false);
  const [minutes, setMinutes] = useState(120);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (action, body) => {
    setBusy(true);
    setError('');
    try {
      onChange(await api(`/api/pc-claim/${action}`, { method: 'POST', body: { ...body, claimId: claim?.id, ids: interrupts.map(item => item.id) } }));
      setChoosing(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  };
  const interrupts = leases.filter((lease) => lease.interruptible);

  return (
    <div className="claim-pc" data-claimed={Boolean(claim)}>
      {claim ? <>
        <strong className="claim-title">The PC is yours {claim.until ? `until ${clock.format(new Date(claim.until))}` : 'until you release it'}</strong>
        <p className="usage-note">Interruptible leases are blocked. Independent jobs may still be running.</p>
        {claim.interrupted.length > 0 && <>
          <h3>Interrupted</h3>
          <Work items={claim.interrupted} status />
        </>}
        <div className="claim-buttons">
          <button className="btn small primary" type="button" disabled={busy} onClick={() => act('release')}>Release</button>
          {claim.until && <button className="btn small" type="button" disabled={busy} onClick={() => act('extend', { minutes: 60 })}>Add an hour</button>}
        </div>
      </> : choosing ? <>
        <div className="chips" role="group" aria-label="How long">
          {LENGTHS.map((length) => (
            <button key={length.label} className="btn small" type="button" aria-pressed={minutes === length.minutes}
              onClick={() => setMinutes(length.minutes)}>{length.label}</button>
          ))}
        </div>
        {interrupts.length ? <>
          <h3>This interrupts</h3>
          <Work items={interrupts} />
          <p className="usage-note">Managed jobs will stop. Other agents must check their leases. Unfinished work may be lost.</p>
        </> : <p className="usage-note">Nothing to interrupt right now.</p>}
        <div className="claim-buttons">
          <button className="btn small primary" type="button" disabled={busy} onClick={() => act('claim', { minutes })}>{busy ? 'Claiming…' : 'Claim now'}</button>
          <button className="btn small" type="button" disabled={busy} onClick={() => setChoosing(false)}>Cancel</button>
        </div>
      </> : <button className="btn small primary" type="button" onClick={() => setChoosing(true)}>Claim PC</button>}
      {error && <p className="usage-note" role="alert">{error}</p>}
    </div>
  );
}
