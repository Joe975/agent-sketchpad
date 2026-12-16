// A chat reference the user copies from one chat and pastes into another.
// The server spots chat IDs in a message and tells the agent where that chat's history is.

const ID_IN_TEXT = /\b[a-z0-9]{6,12}-[0-9a-f]{8}\b/g;

/** The text the Copy reference button puts on the clipboard. */
export function chatRef(session) {
  return `Sketchpad chat ${session.id}`;
}

/** Chat IDs mentioned in a message, first mention first, without repeats. */
export function findChatIds(text) {
  return [...new Set(String(text ?? '').match(ID_IN_TEXT) ?? [])];
}
