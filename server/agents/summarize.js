function clip(s, max) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

const LEAD_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query'];

/** Everything a tool call asks for: the command, file or address first, then every other field by name. */
export function describeInput(input) {
  const show = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  const lead = LEAD_KEYS.find((key) => typeof input?.[key] === 'string');
  const rest = Object.entries(input ?? {}).filter(([key, value]) => key !== lead && value !== undefined);
  return [...(lead ? [input[lead]] : []), ...rest.map(([key, value]) => `${key}: ${show(value)}`)].join('\n');
}

/** One-line description of a tool call, for the tablet log and approval prompts. */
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
