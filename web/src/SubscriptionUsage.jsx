import { useState } from 'react';
import { api } from './api.js';
import UsageWidget, { useUsageReading } from './UsageWidget.jsx';
import './subscription-usage.css';

const PROVIDERS = [
  { id: 'claude', label: 'Claude', title: 'Claude Code', tone: 'orange' },
  { id: 'codex', label: 'Codex', title: 'ChatGPT Codex', tone: 'teal' },
  { id: 'antigravity', label: 'Gemini', title: 'Gemini in Antigravity', tone: 'blue' },
];
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});
const pct = (value) => percent.format(value / 100);

function windowName(window) {
  if (window === 'weekly') return 'Weekly';
  return window.endsWith('h') ? `${window.slice(0, -1)}-hour` : `${window.slice(0, -1)}-day`;
}

function summarizeUsage(id, windows) {
  const current = windows.filter((row) => !row.stale);
  const headline = id === 'claude' ? current.filter((row) => !row.scope) : current;
  const highest = Math.max(...headline.map((row) => row.usedPct));
  if (id !== 'claude') return { value: headline.length ? pct(highest) : null };
  if (highest === 100) return { value: 'Capped' };

  const value = headline.length ? pct(highest) : null;
  const cappedModels = [...new Set(current.filter((row) => row.scope && row.usedPct === 100).map((row) => row.scope))];
  if (cappedModels.length > 1) return { value, status: `${cappedModels.length} models capped` };
  const [model] = cappedModels;
  return { value, status: model ? `${model} capped` : null };
}

function SubscriptionWindow({ row }) {
  const { window, scope, usedPct, resetsAt, stale } = row;
  const reset = resetsAt && new Date(resetsAt);
  return (
    <li className="subscription-window" data-stale={stale}>
      <div className="subscription-window-label">
        <span>{scope ? `${scope} (${windowName(window)})` : windowName(window)}</span>
        <strong>{pct(usedPct)} used</strong>
      </div>
      <progress max="100" value={usedPct} aria-hidden="true" />
      {(reset || stale) && <div className="subscription-window-meta">
        {reset && <span>{reset <= new Date() ? 'Reset' : 'Resets'} {dateTime.format(reset)}</span>}
        {stale && <strong>Stale reading</strong>}
      </div>}
    </li>
  );
}

export default function SubscriptionUsage({ canRefresh = false }) {
  const { data, failed, update } = useUsageReading('/api/subscription-usage', 60_000);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState('');
  const refresh = async () => {
    setUpdating(true);
    setUpdateError('');
    try {
      update(await api('/api/subscription-usage/refresh', { method: 'POST' }));
    } catch (error) {
      setUpdateError(`Update failed: ${error.message}`);
    } finally {
      setUpdating(false);
    }
  };
  const providers = PROVIDERS.map((provider) => {
    const reading = Array.isArray(data) ? data.find(({ id }) => id === provider.id) : null;
    const windows = reading?.windows ?? [];
    const summary = summarizeUsage(provider.id, failed ? [] : windows);
    return { ...provider, windows, observedAt: reading?.observedAt, ...summary };
  });

  return (
    <UsageWidget id="subscription" title="AI subscription usage" readings={providers}
      caption="Percent used in each subscription window"
      actions={canRefresh && <button className="btn small" type="button" disabled={updating} onClick={refresh}>
        {updating ? 'Updating…' : 'Update'}
      </button>}>
      {failed && <p className="usage-note" role="status">Could not refresh the readings.</p>}
      {updateError && <p className="usage-note" role="alert">{updateError}</p>}
      <p className="usage-note">The Claude percentage shows its highest shared limit usage.</p>
      <div className="subscription-providers">
        {providers.map(({ id, title, tone, observedAt, windows }) => (
          <div className="subscription-provider" key={id} data-tone={tone}>
            <div className="subscription-provider-heading">
              <h3>{title}</h3>
              {observedAt && <span>Read {dateTime.format(new Date(observedAt))}</span>}
            </div>
            {windows.length ? <ul>
              {windows.map((row, index) => (
                <SubscriptionWindow key={index} row={failed ? { ...row, stale: true } : row} />
              ))}
            </ul> : <p className="usage-note">{data || failed ? 'No saved reading' : 'Loading readings…'}</p>}
          </div>
        ))}
      </div>
    </UsageWidget>
  );
}
