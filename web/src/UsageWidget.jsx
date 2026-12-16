import { useEffect, useState } from 'react';
import { api } from './api.js';
import './usage-widget.css';

export function useUsageReading(endpoint, interval) {
  const [reading, setReading] = useState({ data: null, failed: false });

  useEffect(() => {
    let mounted = true;
    let pending = false;
    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const data = await api(endpoint);
        if (mounted) setReading({ data, failed: false });
      } catch {
        if (mounted) setReading((previous) => ({ ...previous, failed: true }));
      } finally {
        pending = false;
      }
    }
    refresh();
    const timer = setInterval(refresh, interval);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      mounted = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [endpoint, interval]);

  const update = (data) => setReading({ data, failed: false });
  return { ...reading, update };
}

function close(details) {
  details.open = false;
  details.querySelector('summary').focus();
}

export default function UsageWidget({ id, title, tooltip, readings, caption, actions, children }) {
  return (
    <details className="usage-widget" data-kind={id} name="sketchpad-header-usage" onKeyDown={(event) => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.stopPropagation();
        close(event.currentTarget);
      }
    }}>
      <summary className="usage-summary" title={tooltip || title}>
        <span className="usage-visually-hidden">{title}</span>
        {readings.map(({ label, tone, value, status }) => (
          <span className="usage-reading" key={label} data-tone={tone}>
            <span>{label}</span>
            <strong className={value == null ? 'unavailable' : undefined}>{value ?? '—'}</strong>
            {status && <span className="usage-reading-status" title={status}>{status}</span>}
          </span>
        ))}
        <span className="usage-chevron" aria-hidden="true" />
      </summary>
      <section className="usage-panel" aria-labelledby={`${id}-usage-heading`}>
        <header className="usage-heading">
          <div>
            <h2 id={`${id}-usage-heading`}>{title}</h2>
            {caption && <span>{caption}</span>}
          </div>
          <div className="usage-actions">
            {actions}
            <button className="btn small" type="button" onClick={(event) => close(event.currentTarget.closest('details'))}>Close</button>
          </div>
        </header>
        {children}
      </section>
    </details>
  );
}
