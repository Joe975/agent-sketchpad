import { useRef } from 'react';
import { clampSheetHeight, MAX_FRACTION } from './sheet-height.js';

const KEY = 'sketchpad.sheetHeight';
export function readSheetHeight() {
  try {
    const value = Number(localStorage.getItem(KEY));
    return value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Drag handle for the Replies bottom sheet: drag up to use more of the page. Tap to toggle tall and default. */
export default function SheetGrip({ panelRef }) {
  const drag = useRef(null);

  const apply = (px) => {
    const panel = panelRef.current;
    if (!panel) return null;
    const height = px === null ? null : clampSheetHeight(px, panel.parentElement.clientHeight);
    if (height === null) panel.style.removeProperty('--sheet-h');
    else panel.style.setProperty('--sheet-h', `${height}px`);
    return height;
  };

  const down = (event) => {
    const panel = panelRef.current;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startY: event.clientY, startHeight: panel.offsetHeight, moved: false };
  };
  const move = (event) => {
    const d = drag.current;
    if (!d) return;
    if (Math.abs(event.clientY - d.startY) > 6) d.moved = true;
    if (d.moved) apply(d.startHeight + d.startY - event.clientY);
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    const panel = panelRef.current;
    if (!d || !panel) return;
    if (!d.moved) {
      const tall = panel.offsetHeight > panel.parentElement.clientHeight * 0.8;
      apply(tall ? null : panel.parentElement.clientHeight * MAX_FRACTION);
    }
    const value = panel.style.getPropertyValue('--sheet-h');
    try {
      if (value) localStorage.setItem(KEY, parseInt(value, 10));
      else localStorage.removeItem(KEY);
    } catch {
      // Storage blocked: the height lasts until reload.
    }
  };

  return (
    <div className="sheet-grip" role="separator" aria-orientation="horizontal" aria-label="Drag up to enlarge the chat; tap to toggle"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <span />
    </div>
  );
}
