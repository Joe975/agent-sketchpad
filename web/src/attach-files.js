// Pure helpers for the attachment list, shared by the file chooser and paste.

export const MAX_FILES = 8;
export const MAX_BYTES = 25 * 1024 * 1024;

/** Append picked files, dropping ones over 25 MB and keeping at most MAX_FILES. */
export function addFiles(files, picked) {
  return [...files, ...picked.filter((file) => file.size <= MAX_BYTES)].slice(0, MAX_FILES);
}

/**
 * Files on a paste event's clipboard, renamed so repeated pastes of
 * "image.png" stay distinct. Returns [] when the paste is text only.
 */
export function pastedFiles(clipboardData, now = Date.now(), rename = (file, name) => new File([file], name, { type: file.type })) {
  const files = [...(clipboardData?.files ?? [])];
  return files.map((file, index) => {
    const ext = /\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? (file.type.startsWith('image/') ? `.${file.type.slice(6).replace('jpeg', 'jpg')}` : '');
    return rename(file, `pasted-${now}${files.length > 1 ? `-${index + 1}` : ''}${ext}`);
  });
}

/** True when the clipboard also carries text, so the text paste should go ahead. */
export function pasteHasText(clipboardData) {
  return Boolean(clipboardData?.getData?.('text/plain'));
}
