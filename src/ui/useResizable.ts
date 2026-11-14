import { useCallback, useRef, useState } from "react";

function readNum(key: string, fallback: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

/**
 * A panel dimension (px) changed by dragging a handle; remembered per viewer.
 * `direction` is the sign of the size change when the pointer moves right/down.
 */
export function useResizable(opts: {
  storageKey: string;
  initial: number;
  min: number;
  max: number;
  axis: "x" | "y";
  direction?: 1 | -1;
}) {
  const { storageKey, initial, min, max, axis, direction = 1 } = opts;
  const [size, setSize] = useState(() => readNum(storageKey, initial));
  const [dragging, setDragging] = useState(false);
  const start = useRef({ pos: 0, size: 0 });

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    start.current = { pos: axis === "x" ? e.clientX : e.clientY, size };
    setDragging(true);
  }, [axis, size]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragging) return;
    const delta = (axis === "x" ? e.clientX : e.clientY) - start.current.pos;
    setSize(Math.min(max, Math.max(min, start.current.size + delta * direction)));
  }, [dragging, axis, direction, min, max]);

  const onPointerUp = useCallback(() => {
    setDragging(false);
    try { localStorage.setItem(storageKey, String(Math.round(size))); } catch { /* ignore */ }
  }, [storageKey, size]);

  return {
    size,
    handleProps: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
    dragging,
  };
}
