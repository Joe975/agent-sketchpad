// Unsent text, kept in the browser so a reload, a view change or a closed sheet doesn't lose it.
// Android drops background tabs freely, which reloads the page mid-message.
const KEY = 'sketchpad.drafts';
const MAX_DRAFTS = 40;

function readAll(storage) {
  try {
    const value = JSON.parse(storage.getItem(KEY));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function readDraft(id, storage = globalThis.localStorage) {
  const text = readAll(storage)[id];
  return typeof text === 'string' ? text : '';
}

/** Save the text for one box, or forget it when empty. The oldest drafts go once there are too many. */
export function writeDraft(id, text, storage = globalThis.localStorage) {
  const { [id]: _previous, ...rest } = readAll(storage);
  const entries = Object.entries(text ? { ...rest, [id]: text } : rest).slice(-MAX_DRAFTS);
  try {
    storage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage blocked or full: the text stays in the box, just not across a reload.
  }
}
