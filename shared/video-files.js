/** Video files Sketchpad lists in Videos and collects from an agent's outbox. The browser decides whether it can play the codec. */
export const VIDEO_PATTERN = /\.(mp4|m4v|mov|webm|mkv)$/i;

/** "1:05.40" style time for notes and the timeline. */
export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.00';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${minutes}:${rest.toFixed(2).padStart(5, '0')}`;
}

/** Where a video drawn with object-fit: contain sits inside its box, so taps map to frame fractions. */
export function fitRect(boxWidth, boxHeight, videoWidth, videoHeight) {
  if (!(boxWidth > 0 && boxHeight > 0 && videoWidth > 0 && videoHeight > 0)) return { left: 0, top: 0, width: boxWidth, height: boxHeight };
  // The constrained side fills the box exactly, so no rounding leaves a sliver outside it.
  const wide = boxWidth / videoWidth <= boxHeight / videoHeight;
  const width = wide ? boxWidth : videoWidth * (boxHeight / videoHeight);
  const height = wide ? videoHeight * (boxWidth / videoWidth) : boxHeight;
  return { left: (boxWidth - width) / 2, top: (boxHeight - height) / 2, width, height };
}

/** Notes in time order, which is the order they are numbered in. */
export function sortNotes(notes) {
  return [...notes].sort((a, b) => a.start - b.start || (a.end ?? a.start) - (b.end ?? b.start));
}

/** Notes whose time or range covers `time`. A point note shows for `window` seconds after its frame. */
export function notesAt(notes, time, window = 0.5) {
  return notes.filter((n) => time >= n.start - 1e-3 && time <= (n.end ?? n.start + window) + 1e-3);
}
