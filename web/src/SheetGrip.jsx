import { useEffect, useRef, useState } from 'react';
import { clampSheetHeight, clampSheetWidth, DEFAULT_WIDTH, dockTarget, MAX_FRACTION, SIDE_MIN_WIDTH } from './sheet-layout.js';

const KEYS = { dock: 'sketchpad.sheetDock', height: 'sketchpad.sheetHeight', width: 'sketchpad.sheetWidth' };

export function readSheetLayout() {
  try {
    const size = (key) => Number(localStorage.getItem(key)) || null;
    const dock = localStorage.getItem(KEYS.dock);
    return { dock: ['left', 'right'].includes(dock) ? dock : 'bottom', height: size(KEYS.height), width: size(KEYS.width) };
  } catch {
    return { dock: 'bottom', height: null, width: null };
  }
}

export function saveSheetLayout(layout) {
  try {
    for (const [name, key] of Object.entries(KEYS)) {
      if (layout[name]) localStorage.setItem(key, layout[name]);
      else localStorage.removeItem(key);
    }
  } catch {
    // Storage blocked: the layout lasts until reload.
  }
}

/** True while the window has room for the chat beside the sketch. */
export function useSideRoom() {
  const [query] = useState(() => window.matchMedia(`(min-width: ${SIDE_MIN_WIDTH}px)`));
  const [room, setRoom] = useState(query.matches);
  useEffect(() => {
    const update = () => setRoom(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return room;
}

/** Pointer handlers for a grip. An interrupted drag ends with `cancelled`, so nothing is kept. */
function useDrag(panelRef, { onMove, onEnd }) {
  const drag = useRef(null);
  const step = (event) => {
    const d = drag.current;
    const dx = event.clientX - d.startX;
    const dy = event.clientY - d.startY;
    if (Math.hypot(dx, dy) > 6) d.moved = true;
    return { ...d, dx, dy, x: event.clientX - d.box.left, y: event.clientY - d.box.top };
  };
  const end = (event, cancelled) => {
    if (!drag.current) return;
    const last = step(event);
    drag.current = null;
    onEnd({ ...last, cancelled });
  };
  return {
    onPointerDown: (event) => {
      const panel = panelRef.current;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        startX: event.clientX, startY: event.clientY, moved: false,
        width: panel.offsetWidth, height: panel.offsetHeight, box: panel.parentElement.getBoundingClientRect(),
      };
    },
    onPointerMove: (event) => {
      if (!drag.current) return;
      const now = step(event);
      if (now.moved) onMove(now);
    },
    onPointerUp: (event) => end(event, false),
    onPointerCancel: (event) => end(event, true),
  };
}

/**
 * Handles for the Replies panel. The top one resizes the bottom sheet, and docks the chat when dragged to the
 * left, right or bottom of the window. Docked at a side, the inner edge sets the width. Tapping a resizing
 * handle switches between large and default.
 */
export default function SheetGrip({ panelRef, layout, dock, onChange, onDockHint }) {
  const beside = dock !== 'bottom';
  const show = (name, px) => {
    const { style } = panelRef.current;
    if (px) style.setProperty(name, `${px}px`);
    else style.removeProperty(name);
  };

  const target = (d) => dockTarget({ dock, x: d.x, y: d.y, dx: d.dx, dy: d.dy, width: d.box.width, height: d.box.height });
  const draggedHeight = (d) => clampSheetHeight(d.height - d.dy, d.box.height);
  const moveTo = (next) => {
    const thread = panelRef.current.querySelector('.thread');
    const atEnd = thread && thread.scrollHeight - thread.scrollTop - thread.clientHeight < 24;
    onChange({ dock: next });
    // The text rewraps at the new width; stay on the latest reply.
    if (atEnd) requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
  };
  const topGrip = useDrag(panelRef, {
    onMove: (d) => {
      const next = target(d);
      onDockHint(next);
      if (!beside) show('--sheet-h', next ? layout.height : draggedHeight(d));
    },
    onEnd: (d) => {
      onDockHint(null);
      const next = d.moved && !d.cancelled ? target(d) : null;
      if (next || d.cancelled) show('--sheet-h', layout.height);
      if (next) moveTo(next);
      if (next || d.cancelled || beside) return;
      const tall = d.height > d.box.height * 0.8;
      const tapped = tall ? null : clampSheetHeight(d.box.height * MAX_FRACTION, d.box.height);
      const height = d.moved ? draggedHeight(d) : tapped;
      show('--sheet-h', height);
      onChange({ height });
    },
  });

  const draggedWidth = (d) => clampSheetWidth(d.width + (dock === 'left' ? d.dx : -d.dx), d.box.width);
  const sideGrip = useDrag(panelRef, {
    onMove: (d) => show('--sheet-w', draggedWidth(d)),
    onEnd: (d) => {
      if (d.cancelled) { show('--sheet-w', layout.width); return; }
      const tapped = d.width > DEFAULT_WIDTH * 1.2 ? null : clampSheetWidth(d.box.width * 0.6, d.box.width);
      const width = d.moved ? draggedWidth(d) : tapped;
      show('--sheet-w', width);
      onChange({ width });
    },
  });

  return (
    <>
      <div className="sheet-grip" role="separator" aria-orientation="horizontal" {...topGrip}
        aria-label={beside ? 'Drag to the bottom or the other side to move the chat' : 'Drag up to enlarge the chat or to a side to dock it; tap to toggle'}>
        <span />
      </div>
      {beside && (
        <div className="sheet-grip-side" role="separator" aria-orientation="vertical" {...sideGrip}
          aria-label="Drag to change the chat width; tap to toggle">
          <span />
        </div>
      )}
    </>
  );
}
