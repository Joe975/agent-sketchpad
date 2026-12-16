const MIN_PX = 208;
export const MAX_FRACTION = 0.96;

/** Clamp a dragged sheet height (px) to what fits in its container. */
export function clampSheetHeight(px, containerPx) {
  return Math.round(Math.min(Math.max(px, Math.min(MIN_PX, containerPx)), containerPx * MAX_FRACTION));
}
