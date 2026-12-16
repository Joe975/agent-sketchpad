function clip(s, max) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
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
