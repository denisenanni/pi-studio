// Channel strip: pan knob, volume fader, level meter, mute/solo, name.
// Drags report `phase: "start"` once (so the caller can make one undo step) then live values.

import { useRef } from "react";
import { useMeter } from "./useMeters";

export type DragPhase = "start" | "move";

interface ChannelStripProps {
  name: string;
  color: string;
  volumeDb: number;   // -60 … +6
  pan?: number;       // -1 … 1 (omit to hide the knob, e.g. Main)
  meterId?: string;   // which live meter to show (track id or "main")
  mute?: boolean;
  solo?: boolean;
  onVolume?: (db: number, phase: DragPhase) => void;
  onPan?: (pan: number, phase: DragPhase) => void;
  onMute?: () => void;
  onSolo?: () => void;
  panLabel?: string;  // "Pan" (tracks) / "Bal" (Main)
  fx?: { label: string; bypass: boolean }[]; // effect slot names (Mixer view)
}

const formatPan = (p: number) => (Math.abs(p) < 0.005 ? "C" : p < 0 ? `L ${Math.round(-p * 64)}` : `R ${Math.round(p * 64)}`);

const DB_MIN = -60;
const DB_MAX = 6;
const FADER_TRAVEL_PX = 160; // drag distance for the full range (kept constant regardless of strip height)

const dbToFraction = (db: number) => Math.max(0, Math.min(1, (db - DB_MIN) / (DB_MAX - DB_MIN)));
const round1 = (v: number) => Math.round(v * 10) / 10;

/** Generic vertical drag helper. */
function useVerticalDrag(onChange: ((v: number, phase: DragPhase) => void) | undefined, perPx: number, min: number, max: number) {
  const st = useRef<{ y0: number; v0: number; started: boolean } | null>(null);
  return (e: React.PointerEvent, value: number) => {
    if (!onChange || e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    st.current = { y0: e.clientY, v0: value, started: false };
    const el = e.currentTarget as HTMLElement;
    const move = (ev: PointerEvent) => {
      const s = st.current;
      if (!s) return;
      const fine = ev.shiftKey ? 0.2 : 1;
      const v = Math.max(min, Math.min(max, s.v0 + (s.y0 - ev.clientY) * perPx * fine));
      if (!s.started) { s.started = true; onChange(v, "start"); } else onChange(v, "move");
    };
    const up = () => {
      st.current = null;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
}

/** The meter re-renders on its own every frame; the rest of the strip doesn't. */
function MeterBar({ id }: { id?: string }) {
  const level = useMeter(id ?? "");
  return <div className="sx-meter"><div className="sx-meter-mask" style={{ height: `${(1 - level) * 100}%` }} /></div>;
}

export function ChannelStrip({ name, color, volumeDb, pan, meterId, mute, solo, onVolume, onPan, onMute, onSolo, panLabel, fx }: ChannelStripProps) {
  const faderDrag = useVerticalDrag(onVolume ? (v, ph) => onVolume(round1(v), ph) : undefined, (DB_MAX - DB_MIN) / FADER_TRAVEL_PX, DB_MIN, DB_MAX);
  const panDrag = useVerticalDrag(onPan ? (v, ph) => onPan(Math.round(v * 100) / 100, ph) : undefined, 2 / 150, -1, 1);
  const capBottom = `calc(${dbToFraction(volumeDb) * 100}% - 7px)`;
  const unityBottom = `${dbToFraction(0) * 100}%`;

  return (
    <div className="sx-strip">
      {fx && (
        <div className="sx-strip-fx" title="Audio FX — edit in the Inspector">
          {fx.map((f, i) => <div key={i} className={`sx-strip-fx-slot ${f.bypass ? "bypassed" : ""}`}>{f.label}</div>)}
          {fx.length === 0 && <div className="sx-strip-fx-slot empty">no FX</div>}
        </div>
      )}
      {pan !== undefined ? (
        <div className="sx-pan">
          <div className="sx-pan-label">{panLabel ?? "Pan"}</div>
          <div className="sx-pan-dial">
            <span className="sx-pan-lr">L</span>
            <div
              className="sx-knob interactive"
              style={{ ["--pan" as string]: pan }}
              title="Drag up/down · ⇧ fine · double-click to center"
              onPointerDown={(e) => panDrag(e, pan)}
              onDoubleClick={() => { onPan?.(0, "start"); }}
            >
              <div className="sx-knob-pointer" style={{ transform: `rotate(${pan * 135}deg)` }} />
            </div>
            <span className="sx-pan-lr">R</span>
          </div>
          <div className="sx-pan-value">{formatPan(pan)}</div>
        </div>
      ) : <div className="sx-knob-spacer" />}
      <div className="sx-fader-area">
        <div
          className="sx-fader-track interactive"
          title="Drag · ⇧ for fine · double-click for 0 dB"
          onPointerDown={(e) => faderDrag(e, volumeDb)}
          onDoubleClick={() => onVolume?.(0, "start")}
        >
          <div className="sx-fader-unity" style={{ bottom: unityBottom }} />
          <div className="sx-fader-cap" style={{ bottom: capBottom }} />
        </div>
        <MeterBar id={meterId} />
      </div>
      <span className="sx-db">{volumeDb <= DB_MIN ? "-∞" : volumeDb.toFixed(1)}</span>
      {onMute || onSolo ? (
        <div className="sx-ms">
          <button className={`m ${mute ? "on" : ""}`} onClick={onMute}>M</button>
          <button className={`s ${solo ? "on" : ""}`} onClick={onSolo}>S</button>
        </div>
      ) : <div className="sx-ms-spacer" />}
      <div className="sx-strip-name" style={{ background: color }}>{name}</div>
    </div>
  );
}
