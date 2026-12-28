import {
  IconCycle, IconEditor, IconInspector, IconLibrary, IconMetronome, IconMixer,
  IconExport, IconKeys, IconPlay, IconRecord, IconStop, IconToStart,
} from "./icons";
import { useEffect, useRef, useState } from "react";
import type { EngineStatusKind } from "./useEngineStatus";
import { useLive, type Live } from "./live";
import { MidiIndicator } from "./MidiIndicator";

export type PanelToggles = { library: boolean; inspector: boolean; editor: boolean; mixer: boolean; keyboard: boolean };

interface ControlBarProps {
  isPlaying: boolean;
  cycleOn: boolean;
  metronomeOn: boolean;
  playhead: Live<number>;
  bpm: number;
  timeSignature: [number, number];
  keyLabel: string;
  panels: PanelToggles;
  engine: EngineStatusKind;
  onPlay: () => void;
  onStop: () => void;
  onToStart: () => void;
  onToggleCycle: () => void;
  onToggleMetronome: () => void;
  onRestartEngine: () => void;
  onBpmChange: (bpm: number) => void;
  onTogglePanel: (p: keyof PanelToggles) => void;
  onExport: () => void;
  isRecording: boolean;
  onRecord: () => void;
}

const TEMPO_MIN = 20;
const TEMPO_MAX = 300;

/** The tempo in the control bar. Typing is a draft: it is applied once, on Return or when the field is left, and
 *  dropped on Escape or when it is not a whole tempo in range. The up and down arrows step it (Shift: 10 BPM). */
export function TempoField({ bpm, onChange }: { bpm: number; onChange: (bpm: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  // Set once Return or Escape has settled the draft: the blur that follows must not apply it again.
  const settled = useRef(false);
  const clamp = (v: number) => Math.min(TEMPO_MAX, Math.max(TEMPO_MIN, v));
  // The tempo changed from outside (a song was loaded): a half-typed value is no longer about this song.
  useEffect(() => { setDraft(null); settled.current = false; }, [bpm]);
  const commit = () => {
    if (settled.current) return;
    settled.current = true;
    const text = draft?.trim() ?? "";
    if (/^\d+$/.test(text)) {
      const v = Number(text);
      if (v >= TEMPO_MIN && v <= TEMPO_MAX && v !== bpm) onChange(v);
    }
    setDraft(null);
  };
  return (
    <input
      aria-label="Tempo"
      inputMode="numeric"
      value={draft ?? String(bpm)}
      onFocus={() => { settled.current = false; }}
      onChange={(e) => { settled.current = false; setDraft(e.target.value); }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); commit(); e.currentTarget.blur(); }
        else if (e.key === "Escape") { settled.current = true; setDraft(null); e.currentTarget.blur(); }
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const step = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1);
          setDraft(null);
          const next = clamp(bpm + step);
          if (next !== bpm) onChange(next);
        }
      }}
    />
  );
}

const pad = (n: number, w: number) => String(n).padStart(w, " ");

/** Bar position → LCD bar · beat · division (16ths) · tick (1–240). */
export function positionOf(bar: number, beatsPerBar: number) {
  const beatF = (bar % 1) * beatsPerBar;
  const divF = (beatF % 1) * 4;
  return {
    bar: Math.floor(bar) + 1,
    beat: Math.floor(beatF) + 1,
    div: Math.floor(divF) + 1,
    tick: Math.floor((divF % 1) * 240) + 1,
  };
}

/** Re-renders on its own every frame while playing (the rest of the control bar doesn't). */
function LcdPosition({ playhead, beatsPerBar }: { playhead: Live<number>; beatsPerBar: number }) {
  const bar = useLive(playhead);
  const pos = positionOf(bar, beatsPerBar);
  return (
    <span className="sx-lcd-value">
      {pad(pos.bar, 3)} {pos.beat} {pos.div} {pad(pos.tick, 3)}
    </span>
  );
}

export function ControlBar(p: ControlBarProps) {
  const toggle = (key: keyof PanelToggles, title: string, Icon: typeof IconLibrary) => (
    <button
      className={`sx-btn toggle ${p.panels[key] ? "on" : ""}`}
      title={title}
      onClick={() => p.onTogglePanel(key)}
    >
      <Icon />
    </button>
  );

  return (
    <header className="sx-controlbar">
      <div className="sx-cb-group">
        {toggle("library", "Library (Y)", IconLibrary)}
        {toggle("inspector", "Inspector (I)", IconInspector)}
      </div>

      <div className="sx-cb-spacer" />

      <div className="sx-cb-group">
        <button className="sx-btn" title="Go to start (Return)" onClick={p.onToStart}><IconToStart /></button>
        <button className={`sx-btn play ${p.isPlaying ? "on" : ""}`} title="Play (Space)" onClick={p.onPlay}><IconPlay /></button>
        <button className="sx-btn" title="Stop (Space)" onClick={p.onStop}><IconStop /></button>
        <button className={`sx-btn record ${p.isRecording ? "on" : ""}`} title="Record (R) — records the keyboard onto the armed track" onClick={p.onRecord}><IconRecord /></button>
        <button className={`sx-btn cycle ${p.cycleOn ? "on" : ""}`} title="Cycle (C)" onClick={p.onToggleCycle}><IconCycle /></button>
      </div>

      <div className="sx-lcd" role="group" aria-label="Position and tempo">
        <div className="sx-lcd-cell">
          <LcdPosition playhead={p.playhead} beatsPerBar={p.timeSignature[0]} />
          <span className="sx-lcd-label">bar · beat · div · tick</span>
        </div>
        <div className="sx-lcd-cell">
          <span className="sx-lcd-value">
            <TempoField bpm={p.bpm} onChange={p.onBpmChange} />
          </span>
          <span className="sx-lcd-label">tempo</span>
        </div>
        <div className="sx-lcd-cell">
          <span className="sx-lcd-value">{p.timeSignature[0]}/{p.timeSignature[1]}</span>
          <span className="sx-lcd-label">{p.keyLabel}</span>
        </div>
      </div>

      <div className="sx-cb-group">
        <button className={`sx-btn toggle ${p.metronomeOn ? "on" : ""}`} title="Metronome (K)" onClick={p.onToggleMetronome}><IconMetronome /></button>
      </div>

      <div className="sx-cb-spacer" />

      <div className="sx-cb-group">
        <MidiIndicator engineReady={p.engine === "ready"} />
      </div>

      <div className="sx-cb-group" title={`Audio engine: ${p.engine}`}>
        <span className={`sx-engine-dot ${p.engine}`} />
        <span className="sx-engine-label">{p.engine === "ready" ? "scsynth" : p.engine}</span>
        {p.engine === "error" && (
          <button type="button" className="sx-engine-restart" onClick={p.onRestartEngine}>Restart</button>
        )}
      </div>

      <div className="sx-cb-group">
        <button className="sx-btn" title="Export as Sonic Pi code (.rb) — ⇧⌘E" onClick={p.onExport}><IconExport /></button>
      </div>

      <div className="sx-cb-group">
        {toggle("mixer", "Mixer (X)", IconMixer)}
        {toggle("editor", "Editor (E)", IconEditor)}
        {toggle("keyboard", "Keyboard (⌘K)", IconKeys)}
      </div>
    </header>
  );
}
