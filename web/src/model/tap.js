// Pure tap-vs-drag decision for the viewport (no THREE / DOM, so it unit-tests
// in plain Node).
//
// A pointer-up only counts as a "click the model" (drop a pin, pick a measure
// point, select a part) when the pointer barely moved since pointer-down -
// anything further was an orbit/pan drag. A fingertip wobbles more than a
// mouse, so touch gets a wider slop. A gesture that ever had two fingers down
// (pinch-zoom / two-finger pan) is never a tap, however little the last finger
// to lift moved - otherwise finishing a pinch drops a stray pin.

export const TAP_SLOP_PX = { mouse: 6, pen: 8, touch: 12 };

// gesture: { dx, dy, pointerType, maxPointers }
//   dx/dy        pointer-up position minus pointer-down position (CSS px)
//   pointerType  PointerEvent.pointerType ('mouse' | 'pen' | 'touch')
//   maxPointers  most pointers down at once during the gesture (default 1)
export function isTap({ dx, dy, pointerType = 'mouse', maxPointers = 1 }) {
  if (maxPointers > 1) return false;
  const slop = TAP_SLOP_PX[pointerType] ?? TAP_SLOP_PX.mouse;
  return Math.hypot(dx, dy) <= slop;
}
