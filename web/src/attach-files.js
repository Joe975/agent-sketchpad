// Pure helpers for the attachment list, shared by the file chooser, camera and paste.

export const MAX_FILES = 8;
export const MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Larger files upload on their own before the message. Eight at this size still fit the server's 120 MB message limit. */
export const STREAM_BYTES = 8 * 1024 * 1024;

/** Append picked files, dropping ones of 2 GB or more and keeping at most MAX_FILES. `problem` says what was left out. */
export function addFiles(files, picked) {
  const tooBig = picked.filter((file) => file.size >= MAX_BYTES);
  const all = [...files, ...picked.filter((file) => file.size < MAX_BYTES)];
  const problem = [
    tooBig.length && `Not attached, must be under 2 GB: ${tooBig.map((file) => file.name).join(', ')}.`,
    all.length > MAX_FILES && `Only ${MAX_FILES} files fit in one message.`,
  ].filter(Boolean).join(' ');
  return { files: all.slice(0, MAX_FILES), problem };
}

/**
 * Turn picked files into what the message carries: small ones as data, large ones uploaded first.
 * onProgress gets the uploaded fraction of the large ones, 0 to 1.
 */
export async function packFiles(files, { read, upload, onProgress = () => {} }) {
  const total = files.reduce((sum, file) => sum + (file.size > STREAM_BYTES ? file.size : 0), 0);
  let sent = 0;
  const packed = [];
  // One at a time, so a gallery of videos doesn't compete for the same Wi-Fi.
  for (const file of files) {
    if (file.size <= STREAM_BYTES) {
      packed.push({ name: file.name, data: await read(file) });
      continue;
    }
    onProgress(sent / total);
    const { upload: id } = await upload(file, (part) => onProgress((sent + part * file.size) / total));
    sent += file.size;
    packed.push({ name: file.name, upload: id });
  }
  return packed;
}

const renameFile = (file, name) => new File([file], name, { type: file.type });

function nameByTime(files, prefix, now, rename) {
  return files.map((file, index) => {
    const ext = /\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? (file.type.startsWith('image/') ? `.${file.type.slice(6).replace('jpeg', 'jpg')}` : '');
    return rename(file, `${prefix}-${now}${files.length > 1 ? `-${index + 1}` : ''}${ext}`);
  });
}

/**
 * Files on a paste event's clipboard, renamed so repeated pastes of
 * "image.png" stay distinct. Returns [] when the paste is text only.
 */
export function pastedFiles(clipboardData, now = Date.now(), rename = renameFile) {
  return nameByTime([...(clipboardData?.files ?? [])], 'pasted', now, rename);
}

/** Camera snaps, renamed because some browsers call every one "image.jpg". */
export function cameraFiles(files, now = Date.now(), rename = renameFile) {
  return nameByTime(files, 'photo', now, rename);
}

/** Where a menu goes: beside its button, on the side with more room, inside the viewport. */
export function menuPosition(button, menu, viewport, gap = 8) {
  const clamp = (value, max) => Math.max(gap, Math.min(value, max - gap));
  const above = button.top > viewport.height - button.bottom;
  return {
    left: clamp(button.left, viewport.width - menu.width),
    top: clamp(above ? button.top - menu.height - gap : button.bottom + gap, viewport.height - menu.height),
  };
}

/** True when the clipboard also carries text, so the text paste should go ahead. */
export function pasteHasText(clipboardData) {
  return Boolean(clipboardData?.getData?.('text/plain'));
}
