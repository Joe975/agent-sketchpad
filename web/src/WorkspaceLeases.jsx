import ClaimPc from './ClaimPc.jsx';
import UsageWidget, { useUsageReading } from './UsageWidget.jsx';
import { duration } from './duration.js';
import './workspace-leases.css';

const clock = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function Lease({ lease, now }) {
  return (
    <li>
      <div className="lease-heading">
        <strong>{lease.resource}</strong>
        {lease.mode && lease.mode !== 'exclusive' && <span className="lease-mode">{lease.mode}</span>}
      </div>
      <div className="lease-owner">{lease.owner ?? 'Unknown owner'}{lease.project && <> · {lease.project}</>}</div>
      {lease.task && <div className="lease-task">{lease.task}</div>}
      <dl className="lease-times">
        {lease.since && <div><dt>Since</dt><dd>{clock.format(new Date(lease.since))} ({duration(lease.since, now)})</dd></div>}
        {lease.heartbeat && <div><dt>Last heartbeat</dt><dd>{now - lease.heartbeat < 60_000 ? 'just now' : `${duration(lease.heartbeat, now)} ago`}</dd></div>}
        {lease.expires && <div><dt>Expires</dt><dd>{clock.format(new Date(lease.expires))} (in {duration(now, lease.expires)})</dd></div>}
      </dl>
    </li>
  );
}

export default function WorkspaceLeases() {
  const { data, failed, update } = useUsageReading('/api/leases', 15_000);
  const available = !failed && data?.available;
  const leases = data?.leases ?? [];
  const claim = available ? data.claim : null;
  const now = Date.now();
  const status = failed || data?.available === false ? 'Lease registry unavailable.' : !data ? 'Loading leases…' : '';
  const until = claim?.until && time.format(new Date(claim.until));
  const reading = claim
    ? { label: until ? 'Yours until' : 'PC', tone: 'teal', value: until || 'Yours' }
    : { label: 'Leases', tone: available && leases.length ? 'orange' : 'teal', value: available ? String(leases.length) : null };

  return (
    <UsageWidget id="leases" title="Workspace leases"
      tooltip={status || (claim ? `The PC is yours until ${until || 'you release it'}` : leases.length ? `${leases.length} open: ${leases.map((lease) => lease.resource).join(', ')}` : 'No open leases')}
      caption={data?.checkedAt && `Checked ${clock.format(new Date(data.checkedAt))}`}
      readings={[reading]}>
      {status && <p className="usage-note" role="status">{status}</p>}
      {/* A server from before the claim button sends no claim field. */}
      {available && <ClaimPc claim={data.claim} leases={leases} onChange={update} />}
      {available && !claim && !leases.length && <p className="usage-note">No open leases.</p>}
      {leases.length > 0 && <ul className="lease-list">
        {leases.map((lease) => <Lease key={lease.id ?? lease.resource} lease={lease} now={now} />)}
      </ul>}
    </UsageWidget>
  );
}
