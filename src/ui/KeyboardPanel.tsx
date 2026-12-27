// On-screen keyboard (bottom panel): keys light up with incoming MIDI; click/drag to play;
// musical typing on the computer keyboard (Logic-style A W S E D … row).
// Every note goes through Rust (`midi_play`) — the same path as a hardware keyboard.

import { memo, useEffect, useRef, useState } from "react";
import { isDialogOpen } from "./Modal";
import { isHandleTarget } from "./keyTarget";
import { midiPlay } from "../engine/midi";
import { useNoteHeld } from "./midiNotes";

const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const BLACK = new Set([1, 3, 6, 8, 10]);
const OCTAVES = 4;
const STORAGE = "sx-keyboard";

/** Musical typing: key → semitones above the typing octave's C (Logic layout). */
const TYPING: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11,
  k: 12, o: 13, l: 14, p: 15, ";": 16, "'": 17,
};

type Settings = { low: number; velocity: number; typing: boolean };

function readSettings(): Settings {
  const d: Settings = { low: 48, velocity: 90, typing: true };
  try { return { ...d, ...JSON.parse(localStorage.getItem(STORAGE) ?? "{}") }; } catch { return d; }
}

const noteName = (m: number) => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`;

export function KeyboardPanel({ targetName, armed }: { targetName: string | null; armed: boolean }) {
  const [s, setS] = useState<Settings>(readSettings);
  const update = (patch: Partial<Settings>) => setS((cur) => {
    const next = { ...cur, ...patch };
    try { localStorage.setItem(STORAGE, JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  });
  const live = useRef(s);
  live.current = s;

  // Mouse: press/drag across keys (glissando), release anywhere.
  const mouseNote = useRef<number | null>(null);
  const mouseOn = (n: number) => {
    if (mouseNote.current === n) return;
    if (mouseNote.current !== null) midiPlay(mouseNote.current, 0);
    mouseNote.current = n;
    midiPlay(n, live.current.velocity);
  };
  useEffect(() => {
    const up = () => {
      if (mouseNote.current !== null) midiPlay(mouseNote.current, 0);
      mouseNote.current = null;
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => { window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
  }, []);

  // Musical typing — captured before the app's own shortcuts while this panel is open.
  useEffect(() => {
    const down = new Map<string, number>(); // key → note it started (octave may change while held)
    const typingBase = () => live.current.low + 12;
    const onDown = (e: KeyboardEvent) => {
      if (isDialogOpen()) return;   // a dialog is open: its keys are its own
      const st = live.current;
      if (!st.typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (isHandleTarget(e.target)) return;   // a focused window handle takes its keys
      const k = e.key.toLowerCase();
      if (k in TYPING) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (e.repeat || down.has(k)) return;
        const n = typingBase() + TYPING[k];
        down.set(k, n);
        midiPlay(n, st.velocity);
        return;
      }
      const step = { z: -12, x: 12 }[k as "z" | "x"];
      if (step) { e.preventDefault(); e.stopImmediatePropagation(); update({ low: Math.max(0, Math.min(84, st.low + step)) }); return; }
      const vel = { c: -16, v: 16 }[k as "c" | "v"];
      if (vel) { e.preventDefault(); e.stopImmediatePropagation(); update({ velocity: Math.max(1, Math.min(127, st.velocity + vel)) }); }
    };
    const onUp = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const n = down.get(k);
      if (n === undefined) return;
      down.delete(k);
      midiPlay(n, 0);
    };
    const releaseAll = () => { for (const n of down.values()) midiPlay(n, 0); down.clear(); };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", releaseAll);
    return () => {
      releaseAll();
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", releaseAll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const notes = Array.from({ length: OCTAVES * 12 + 1 }, (_, i) => s.low + i).filter((n) => n <= 127);
  const whites = notes.filter((n) => !BLACK.has(n % 12));
  const whiteW = 100 / whites.length; // percent
  const typingLow = s.low + 12;

  return (
    <>
      <div className="sx-panel-header sx-kb-header">
        <span>Keyboard</span>
        <span className="sx-kb-target">
          {targetName ? <>Plays <b>{targetName}</b>{armed ? <span className="sx-kb-armed"> ● armed</span> : null}</> : "Select a track to play"}
        </span>
        <div className="sx-toolbar-group" style={{ marginLeft: "auto" }}>
          <button className="sx-mini-btn" title="Octave down (Z)" onClick={() => update({ low: Math.max(0, s.low - 12) })}>−</button>
          <span className="sx-kb-octave">{noteName(s.low)}–{noteName(Math.min(127, s.low + OCTAVES * 12))}</span>
          <button className="sx-mini-btn" title="Octave up (X)" onClick={() => update({ low: Math.min(84, s.low + 12) })}>+</button>
        </div>
        <label className="sx-toolbar-group" title="Velocity for mouse / typing (C / V)">
          <span>Velocity</span>
          <input type="range" min={1} max={127} value={s.velocity} onChange={(e) => update({ velocity: Number(e.target.value) })} className="sx-zoom" />
          <span className="sx-kb-num">{s.velocity}</span>
        </label>
        <label className="sx-toolbar-group" title="Play notes with the computer keyboard: A W S E D F T G Y H U J K…">
          <input type="checkbox" checked={s.typing} onChange={(e) => update({ typing: e.target.checked })} />
          <span>Musical typing</span>
        </label>
        {s.typing && (
          <span
            className="sx-kb-hint"
            title="While musical typing is on, letter keys play notes: Z/X change the octave, C/V the velocity. Shortcuts like C (cycle) and K (metronome) are off until you untick it or close this panel (⌘K)."
          >
            Letters play notes · Z/X octave · C/V velocity · shortcuts like C, K are off
          </span>
        )}
      </div>
      <div className="sx-kb-body">
        <div className="sx-kb">
          {whites.map((n, i) => (
            <Key key={n} note={n} black={false} style={{ left: `${i * whiteW}%`, width: `${whiteW}%` }}
              label={[
                s.typing && n >= typingLow && n <= typingLow + 17 ? typingLabel(n - typingLow) : "",
                n % 12 === 0 ? noteName(n) : "",
              ].filter(Boolean).join("\n")}
              onPress={mouseOn} />
          ))}
          {notes.filter((n) => BLACK.has(n % 12)).map((n) => {
            const whiteIndex = whites.filter((w) => w < n).length; // black sits on the boundary
            return (
              <Key key={n} note={n} black style={{ left: `calc(${whiteIndex * whiteW}% - ${whiteW * 0.3}%)`, width: `${whiteW * 0.6}%` }}
                label={s.typing && n >= typingLow && n <= typingLow + 17 ? typingLabel(n - typingLow) : ""}
                onPress={mouseOn} />
            );
          })}
        </div>
      </div>
    </>
  );
}

function typingLabel(semitone: number): string {
  const k = Object.entries(TYPING).find(([, v]) => v === semitone)?.[0];
  return k ? k.toUpperCase() : "";
}

/** One key; subscribes only to its own held state, so playing re-renders just that key. */
const Key = memo(function Key({ note, black, style, label, onPress }: {
  note: number; black: boolean; style: React.CSSProperties; label: string; onPress: (n: number) => void;
}) {
  const held = useNoteHeld(note);
  return (
    <div
      className={`sx-kb-key ${black ? "black" : "white"} ${held ? "held" : ""}`}
      style={style}
      title={noteName(note)}
      onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); onPress(note); } }}
      onPointerEnter={(e) => { if (e.buttons & 1) onPress(note); }}
    >
      {label && <span className="sx-kb-label">{label.split("\n").map((l, i) => <span key={i} className={i === 0 && label.includes("\n") ? "sx-kb-letter" : ""}>{l}</span>)}</span>}
    </div>
  );
});
