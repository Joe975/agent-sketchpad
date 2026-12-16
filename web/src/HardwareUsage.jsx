import UsageWidget, { useUsageReading } from './UsageWidget.jsx';
import './hardware-usage.css';

const METRICS = [
  { key: 'cpu', label: 'CPU', tone: 'teal' },
  { key: 'ram', label: 'RAM', tone: 'blue' },
  { key: 'gpu', label: 'GPU', tone: 'orange' },
];
const sampleTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const pct = (value) => value == null ? '—' : `${Math.round(value)}%`;
const bytes = (value) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
};

function Disks({ disks }) {
  if (!disks?.length) return null;
  return (
    <section className="hardware-disks" aria-label="Disk space">
      <h3>Disk space</h3>
      <ul>
        {disks.map((disk) => (
          <li key={disk.drive} data-tone={disk.used >= 90 ? 'bad' : 'blue'}>
            <div className="hardware-disk-heading">
              <strong>{disk.drive}</strong>
              <span>{bytes(disk.free)} free of {bytes(disk.total)}</span>
              <strong className="hardware-disk-pct">{pct(disk.used)}</strong>
            </div>
            <div className="hardware-disk-bar" role="meter" aria-label={`${disk.drive} used`}
              aria-valuenow={Math.round(disk.used)} aria-valuemin="0" aria-valuemax="100">
              <span style={{ width: `${disk.used}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function History({ samples, metric }) {
  return (
    <div className="hardware-history" aria-hidden="true">
      {samples.map((sample, index) => (
        <span key={index} className={sample[metric] == null ? 'missing' : undefined}
          style={{ '--load': `${sample[metric] ?? 0}%` }} />
      ))}
    </div>
  );
}

export default function HardwareUsage({ machineName = 'This PC' }) {
  const { data: reading, failed } = useUsageReading('/api/hardware', 10_000);
  const latest = reading?.latest;
  const samples = reading?.history ?? [];
  const historyAvailable = METRICS.some(({ key }) => samples.some((sample) => sample[key] != null));
  const status = failed || reading?.available === false ? 'Hardware monitor unavailable.'
    : !reading ? 'Loading readings…' : !latest ? 'Waiting for the first reading.'
      : !reading.fresh ? 'The last reading is stale.' : '';
  const readings = METRICS.map(({ key, label, tone }) => ({
    label, tone, value: !failed && reading?.fresh && latest?.[key] != null ? pct(latest[key]) : null,
  }));

  return (
    <UsageWidget id="hardware" title={`${machineName} hardware`} tooltip={status}
      caption={latest && `Last sample ${sampleTime.format(new Date(latest.at))}`} readings={readings}>
      {status && <p className="usage-note" role="status">{status}</p>}
      {historyAvailable && <p className="usage-note">Last hour of usage, in one-minute averages. Gaps show missing readings.</p>}
      <div className="hardware-metrics">
        {METRICS.map(({ key, label, tone }) => (
          <div className="hardware-metric" key={key} data-metric={key} data-tone={tone}>
            <div className="hardware-metric-heading"><h3>{label}</h3><strong>{pct(latest?.[key])}</strong></div>
            {historyAvailable && <History samples={samples} metric={key} />}
          </div>
        ))}
      </div>
      <dl className="hardware-gpu">
        <div><dt>GPU memory</dt><dd>{pct(latest?.vram)}</dd></div>
        <div><dt>GPU temperature</dt><dd>{latest?.temperature == null ? '—' : `${Math.round(latest.temperature)} °C`}</dd></div>
        <div><dt>GPU board power</dt><dd>{latest?.power == null ? '—' : `${Math.round(latest.power)} W`}</dd></div>
      </dl>
      <Disks disks={reading?.disks} />
    </UsageWidget>
  );
}
