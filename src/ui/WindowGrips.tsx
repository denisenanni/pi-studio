// The two grips on the Inspector waveform, one per handle of the sample's window. Start's grip is on the top half and
// Finish's on the bottom half, so both can be grabbed when they are 1% apart. A grip reports what happened and changes
// nothing itself: the panel decides what a drag or a key does (see SamplePanel).

import { useEffect, useRef } from "react";
import { fractionOf } from "../project/windowHandles";

export type GripKey = "start" | "finish";
export type GripStep = "forward" | "back" | "min" | "max";

export type WindowGripsProps = {
  start: number;
  finish: number;
  locked: { start: boolean; finish: boolean };
  onDown: (which: GripKey) => void;
  /** `fraction`: the pointer across the waveform; `widthPx`: its width; `fine`: Option is held; `dFraction`: the pointer's
   *  movement since the last report (for a fine drag, which moves by that and not to the pointer). */
  onMove: (which: GripKey, fraction: number, widthPx: number, fine: boolean, dFraction: number) => void;
  onUp: () => void;
  onCancel: () => void;
  onKey: (which: GripKey, step: GripStep, shift: boolean, repeat: boolean) => void;
  onKeyUp: (which: GripKey) => void;
  onBlur: (which: GripKey) => void;
};

const KEY_STEP: Record<string, GripStep> = {
  ArrowRight: "forward", ArrowUp: "forward", ArrowLeft: "back", ArrowDown: "back", Home: "min", End: "max",
};

export function WindowGrips(props: WindowGripsProps) {
  // The pointer's last position across the waveform: a fine drag moves by the change since then.
  const lastFraction = useRef(0);
  const { start, finish, locked } = props;
  const overlay = useRef<HTMLDivElement>(null);
  // The drag in progress, if any. A ref: moving the pointer must not re-render the panel for every event.
  const dragging = useRef<GripKey | null>(null);
  // Whether the pointer is captured for the drag. Without it, leaving the grip ends the drag.
  const captured = useRef(false);
  const latest = useRef(props);
  latest.current = props;

  // Escape drops a drag (or a held key's draft) wherever the focus is. With nothing being dragged or focused here, nothing happens.
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const focusHere = overlay.current?.contains(document.activeElement) ?? false;
      if (dragging.current === null && !focusHere) return;
      dragging.current = null;
      latest.current.onCancel();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, []);

  const grip = (which: GripKey, pos: number) => {
    const isLocked = locked[which];
    const label = which === "start" ? "Start" : "Finish";
    return (
      <div
        role="slider"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pos * 1000) / 10}
        aria-valuetext={`${Math.round(pos * 1000) / 10}%`}
        aria-disabled={isLocked || undefined}
        tabIndex={isLocked ? -1 : 0}
        className={`sx-wave-grip sx-wave-grip-${which}${isLocked ? " locked" : ""}`}
        style={{ left: `${pos * 100}%`, top: which === "start" ? "0%" : "50%", height: "50%" }}
        onPointerDown={(e) => {
          // Only the primary button edits: a right or middle click opens nothing and moves nothing.
          if (isLocked || e.button !== 0) return;
          e.preventDefault();
          // Keeps the drag when the pointer leaves the grip. Without capture (no active pointer) the drag still runs,
          // it just stops when the pointer leaves the grip.
          try { e.currentTarget.setPointerCapture(e.pointerId); captured.current = true; } catch { captured.current = false; }
          e.currentTarget.focus();
          lastFraction.current = overlay.current ? fractionOf(e.clientX, overlay.current.getBoundingClientRect()) : 0;
          dragging.current = which;
          latest.current.onDown(which);
        }}
        onPointerMove={(e) => {
          const at = dragging.current;
          if (at === null || !overlay.current) return;
          const rect = overlay.current.getBoundingClientRect();
          const fraction = fractionOf(e.clientX, rect);
          const dFraction = fraction - lastFraction.current;
          lastFraction.current = fraction;
          latest.current.onMove(at, fraction, rect.width, e.altKey, dFraction);
        }}
        onPointerLeave={() => {
          if (dragging.current === null || captured.current) return;
          dragging.current = null;
          latest.current.onUp();
        }}
        onPointerUp={() => {
          if (dragging.current === null) return;
          dragging.current = null;
          latest.current.onUp();
        }}
        onPointerCancel={() => {
          if (dragging.current === null) return;
          dragging.current = null;
          latest.current.onCancel();
        }}
        onKeyDown={(e) => {
          const step = KEY_STEP[e.key];
          if (!step) return;
          // The arrows and Home/End are the handle's own: the window's shortcuts must not see them.
          e.stopPropagation();
          if (isLocked) return;
          e.preventDefault();
          latest.current.onKey(which, step, e.shiftKey, e.repeat);
        }}
        // A release or a blur ends a held key, but not a drag: that ends on the pointer.
        onKeyUp={(e) => { if (KEY_STEP[e.key] && dragging.current === null) latest.current.onKeyUp(which); }}
        onBlur={() => { if (dragging.current === null) latest.current.onBlur(which); }}
      >
        <span className="sx-wave-grip-tab" />
      </div>
    );
  };

  return (
    <div className="sx-wave-grips" ref={overlay}>
      {grip("start", start)}
      {grip("finish", finish)}
    </div>
  );
}
