const tokens = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));

export function ContextMeter({ context, detail = false }) {
  if (!context) return null;
  const { used, window } = context;
  if (!window) return <small className="context-meter">{tokens(used)} tokens used</small>;
  const percent = Math.min(100, Math.round((used / window) * 100));
  const level = percent >= 90 ? 'high' : percent >= 70 ? 'warn' : 'ok';
  return (
    <span className={`context-meter ${level}`} role="meter" aria-label="Context window used"
      aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}
      title={`${tokens(used)} of ${tokens(window)} tokens`}>
      <span className="context-bar"><span style={{ width: `${percent}%` }} /></span>
      <small>{percent}%{detail && ` (${tokens(used)} of ${tokens(window)} tokens)`}</small>
    </span>
  );
}
