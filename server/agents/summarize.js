function clip(s, max) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** One-line description of a tool call, for the tablet log. */
export function summarizeTool(name, input = {}, max = 160) {
  const i = input ?? {};
  const pick = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.prompt;
  if (pick !== undefined) return clip(pick, max);
  try {
    return clip(JSON.stringify(i), max);
  } catch {
    return '';
  }
}

const MAX_REQUEST = 20_000;
const MAIN_KEYS = ['command', 'file_path', 'path', 'url', 'pattern', 'query'];

/**
 * Everything an approval would allow, for the person deciding: the whole command, or the file and
 * every other field. Says so if it has to cut anything.
 */
export function describeRequest(input) {
  const entries = Object.entries(input ?? {}).filter(([, value]) => value !== undefined && value !== null);
  const main = MAIN_KEYS.map((key) => entries.find(([name, value]) => name === key && typeof value === 'string')).find(Boolean);
  const show = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  const text = [main?.[1], ...entries.filter((entry) => entry !== main).map(([key, value]) => {
    const shown = show(value);
    return `${key}:${shown.includes('\n') ? '\n' : ' '}${shown}`;
  })].filter(Boolean).join('\n\n');
  return text.length > MAX_REQUEST ? `${text.slice(0, MAX_REQUEST)}\n\n[${text.length - MAX_REQUEST} more characters not shown]` : text;
}
