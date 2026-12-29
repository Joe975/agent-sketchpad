const MIN_HEIGHT = 208;
const MIN_WIDTH = 300;
/** Room a side panel always leaves for the sketch. */
const MIN_CANVAS = 240;
const MIN_TRAVEL = 80;
export const DEFAULT_WIDTH = 400;
export const MAX_FRACTION = 0.96;
/** Narrower than this, the chat is always the bottom sheet. */
export const SIDE_MIN_WIDTH = 900;

/** Clamp a dragged sheet height (px) to what fits in its container. */
export function clampSheetHeight(px, containerPx) {
  return Math.round(Math.min(Math.max(px, Math.min(MIN_HEIGHT, containerPx)), containerPx * MAX_FRACTION));
}

/** Clamp a dragged side panel width (px) so the sketch stays usable beside it. */
export function clampSheetWidth(px, containerPx) {
  return Math.round(Math.max(MIN_WIDTH, Math.min(px, containerPx - MIN_CANVAS)));
}

/**
 * Where the chat would dock if the grip were let go here, or null to stay put.
 * x and y are the pointer inside the container; dx and dy are how far it has come,
 * so resizing with a finger that started near an edge never docks.
 */
export function dockTarget({ dock, x, y, dx, dy, width, height }) {
  if (width < SIDE_MIN_WIDTH) return null;
  const edge = Math.max(72, width * 0.1);
  if (dock !== 'left' && x < edge && dx < -MIN_TRAVEL) return 'left';
  if (dock !== 'right' && x > width - edge && dx > MIN_TRAVEL) return 'right';
  if (dock !== 'bottom' && y > height * 0.75 && dy > MIN_TRAVEL) return 'bottom';
  return null;
}
