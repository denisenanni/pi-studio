import { useEffect, useId, useRef, useState } from "react";
import type { Action } from "../project/store";
import { isUserSample, sampleLabel, type Project, type RrandRange, type Track } from "../project/types";
import { envelopeOf, filterOf, parseTyped, rateControl, rateValue, setEnvelope, setFilter, setPitch, setWindow, windowOf } from "../project/sampleRate";
import { windowState } from "../project/sampleWindow";
import type { SampleFacts } from "../project/sampleControls";
import { fineMoveHandle, limitsOf, moveHandle, stepHandle, windowGap, type Win } from "../project/windowHandles";
import type { GripKey } from "./WindowGrips";
import { getSample } from "../engine/client";
import { useLibrary } from "../engine/libraryApi";
import { missingFileName } from "../project/relink";
import { stretchEnabled } from "../project/stretch";
import { useSampleWave } from "./useSampleWave";
import { Waveform, type WaveView } from "./Waveform";

/** The Inspector's controls for a sample track's own sound. Writes the whole params object (the store
 *  replaces `params` as a whole). */
export function SamplePanel({ track, project, dispatch, onLocate }: { track: Track; project: Project; dispatch: (a: Action) => void; onLocate?: () => void }) {
  const library = useLibrary();
  // Missing only once the library has been read: before that, a sample not yet listed is not known to be gone.
  const missing = library.loaded ? missingFileName(track, project, new Set(library.samples.map((s) => s.id))) : null;
  const { speed, reverse } = rateControl(track.params.rate);
  // The window draft: the handle being dragged or held with a key. It is written once, when the drag or the key ends.
  const [winDraftState, setWinDraftState] = useState<WindowDraft | null>(null);
  const draftRef = useRef<WindowDraft | null>(null);
  const trackRef = useRef(track);
  trackRef.current = track;
  const projectRef = useRef(project);
  projectRef.current = project;
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const setWinDraft = (d: WindowDraft | null) => { draftRef.current = d; setWinDraftState(d); };
  // The boxes and the waveform show the draft while it is live; the song is unchanged until it is written.
  const winDraft = liveDraft(track, project, winDraftState);
  // The draft's moved handle is already placed by moveHandle; with no gap here, setWindow only stops it at the other
  // handle as stored, which the draft keeps for a single-handle drag.
  const shownTrack = winDraft ? { ...track, params: setWindow(track.params, winDraft.win, 0) } : track;
  const bounds = windowOf(shownTrack.params);
  const view = useWaveView(shownTrack, project);
  // The sample's length sets the smallest gap between the handles (1%, or 20 ms of a longer sample).
  const seconds = secondsOf(track.sample, view.kind === "ready" ? view.wave : undefined);
  const gap = windowGap(seconds);
  const lock = view.kind === "ready" ? view.state.lock : {};
  const commitDraft = () => {
    const t = trackRef.current;
    const d = liveDraft(t, projectRef.current, draftRef.current);
    setWinDraft(null);
    if (!d || !alive.current) return;
    const next = setWindow(t.params, { start: d.win.start, finish: d.win.finish }, gap);
    if ([...new Set([...Object.keys(next), ...Object.keys(t.params)])].every((k) => next[k] === t.params[k])) return;
    dispatch({ type: "updateTrack", trackId: t.id, patch: { params: next } });
  };
  const currentDraft = (): WindowDraft => {
    const t = trackRef.current;
    const w = windowOf(t.params);
    return liveDraft(t, projectRef.current, draftRef.current) ?? { track: t, project: projectRef.current, win: w };
  };
  const grips = view.kind === "ready" ? {
    start: bounds.start, finish: bounds.finish, locked: { start: !!lock.start, finish: !!lock.finish },
    onDown: () => { setWinDraft(currentDraft()); },
    // A move or a key repeat only continues a live draft: once a draft is dropped (undo, a track or sample change,
    // Escape), nothing rebuilds it from the stored window.
    onMove: (which: GripKey, fraction: number, widthPx: number, fine: boolean, dFraction: number) => {
      const d = liveDraft(trackRef.current, projectRef.current, draftRef.current);
      if (!d) return;
      // Option held: the handle moves at most 5 ms per pixel (fineMoveHandle); otherwise it follows the pointer.
      const win = fine ? fineMoveHandle(d.win, which, dFraction, widthPx, seconds) : moveHandle(d.win, which, fraction, gap);
      setWinDraft({ ...d, win });
    },
    onUp: () => { commitDraft(); },
    onCancel: () => { setWinDraft(null); },
    onKey: (which: GripKey, step: "forward" | "back" | "min" | "max", shift: boolean, repeat: boolean) => {
      const live = liveDraft(trackRef.current, projectRef.current, draftRef.current);
      if (!live && repeat) return;
      const d = live ?? currentDraft();
      const win: Win = step === "min" || step === "max"
        ? moveHandle(d.win, which, limitsOf(d.win, which, gap)[step], gap)
        : stepHandle(d.win, which, step === "forward" ? 1 : -1, shift ? 0.1 : 0.01, gap);
      setWinDraft({ ...d, win });
    },
    // A held key is written when it is released; a blur writes what is held. (The grips skip both during a drag.)
    onKeyUp: () => { commitDraft(); },
    onBlur: () => { commitDraft(); },
  } : undefined;
  // The wave left the ready state (a load, a restart): the handles are gone, so a draft cannot finish. Dropped.
  const ready = view.kind === "ready";
  useEffect(() => { if (!ready) setWinDraft(null); }, [ready]);
  // The Rate box keeps what is typed until it is committed (blur or Enter). Reverse needs that typed speed too.
  const [draft, setDraft] = useState<string | null>(null);
  // Only a change reaches the store: a no-op edit would be an undo step that changes nothing.
  const writeParams = (params: Record<string, number>) => {
    const keys = new Set([...Object.keys(params), ...Object.keys(track.params)]);
    if ([...keys].every((k) => params[k] === track.params[k])) return;
    dispatch({ type: "updateTrack", trackId: track.id, patch: { params } });
  };
  // × on a random range: the range goes, and the stored value stays (or the default, when there is none). One undo step.
  const removeRange = (key: string) => {
    const rest = { ...track.rrandParams };
    delete rest[key];
    dispatch({ type: "updateTrack", trackId: track.id, patch: { rrandParams: rest } });
  };
  const write = (nextSpeed: number, nextReverse: boolean) => {
    const params = { ...track.params };
    const value = rateValue(nextSpeed, nextReverse);
    if (value === undefined) delete params.rate;
    else params.rate = value;
    writeParams(params);
  };
  // Once committed the draft is cleared, so a blur that follows an Enter writes nothing.
  const commit = () => {
    if (draft === null) return;
    const typed = parseTyped(draft);
    // Text that is not a number keeps the speed; an empty box is speed 1 (rateValue turns NaN into 1).
    if (Number.isFinite(typed) || draft.trim() === "") write(Math.abs(typed), reverse);
    setDraft(null);
  };
  const env = envelopeOf(track.params);
  return (
    <div className="sx-sample-panel">
      {missing ? (
        <div className="sx-missing" role="status">
          <p>&quot;{missing}&quot; is missing. The track is silent until you locate the file. Importing the same file also reconnects it.</p>
          {onLocate && <button type="button" className="sx-missing-btn" onClick={onLocate}>Locate file…</button>}
        </div>
      ) : (
        <Waveform view={view} grips={grips} />
      )}
      <div className="sx-sample-group">
        {track.rrandParams.rate ? (
          <RangeRow label="Rate" text={rangeText(track.rrandParams.rate, 1)} onRemove={() => removeRange("rate")} />
        ) : (
        <label className="sx-inspector-option" title="Playback speed. 1 is the sample as recorded; 2 is an octave up and twice as fast.">
          <span className="sx-inspector-name">Rate</span>
          <input
            // A text box: a number box turns a half-typed "0." into an empty value, which loses the typing.
            type="text"
            inputMode="decimal"
            aria-label="Rate"
            value={draft ?? String(speed)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setDraft(null);
            }}
          />
          <span className="sx-inspector-unit" />
        </label>
        )}
        <div className="sx-inspector-toggles">
          <label title="Play the sample backwards (a negative rate).">
            <input type="checkbox" checked={reverse} onChange={(e) => {
              // A speed typed but not committed is the speed Reverse keeps.
              const current = draft !== null ? Math.abs(parseTyped(draft)) : speed;
              setDraft(null);
              write(current, e.target.checked);
            }} />
            Reverse
          </label>
          <label title="Play the sample at the speed that fills its pattern length exactly (Sonic Pi's beat_stretch). Keeps loops in time at any tempo.">
            <input type="checkbox" checked={stretchEnabled(track)}
              onChange={(e) => dispatch({ type: "updateTrack", trackId: track.id, patch: { stretch: e.target.checked } })} />
            Stretch
          </label>
        </div>
      </div>
      <div className="sx-sample-group">
        <NumberField label="Start" unit="%" range={track.rrandParams.start} rangeScale={100} onRemoveRange={() => removeRange("start")} title="Where playback starts, as a percentage of the sample. Start is kept below Finish."
          shown={pct(bounds.start)} onCommit={(v) => writeParams(setWindow(track.params, { start: v / 100 }, gap))} />
        <NumberField label="Finish" unit="%" range={track.rrandParams.finish} rangeScale={100} onRemoveRange={() => removeRange("finish")} title="Where playback ends, as a percentage of the sample."
          shown={pct(bounds.finish)} onCommit={(v) => writeParams(setWindow(track.params, { finish: v / 100 }, gap))} />
      </div>
      <div className="sx-sample-group">
        <NumberField label="Attack" unit="beats" range={track.rrandParams.attack} rangeScale={1} onRemoveRange={() => removeRange("attack")} title="How long the sample takes to reach full level, in beats (0 = at once)."
          shown={num(env.attack)} onCommit={(v) => writeParams(setEnvelope(track.params, "attack", v))} />
        <NumberField label="Release" unit="beats" range={track.rrandParams.release} rangeScale={1} onRemoveRange={() => removeRange("release")} title="How long the sample takes to fade out after it ends, in beats."
          shown={num(env.release)} onCommit={(v) => writeParams(setEnvelope(track.params, "release", v))} />
      </div>
      <div className="sx-sample-group">
        <NumberField label="Pitch" unit="st" range={track.rrandParams.rpitch} rangeScale={1} onRemoveRange={() => removeRange("rpitch")} title="Pitch of the whole track, in semitones (12 is an octave up). A hit can add its own pitch in the Editor."
          shown={num(track.params.rpitch ?? 0)} onCommit={(v) => writeParams(setPitch(track.params, v))} />
        <NumberField label="Lowpass" emptyWord="off" range={track.rrandParams.lpf} rangeScale={1} onRemoveRange={() => removeRange("lpf")} title="Cuts the high notes, as a MIDI note (higher lets more through). off = no filter."
          shown={filterOf(track.params, "lpf") === undefined ? "off" : num(filterOf(track.params, "lpf")!)}
          onCommit={(v) => writeParams(setFilter(track.params, "lpf", v))} />
        <NumberField label="Highpass" emptyWord="off" range={track.rrandParams.hpf} rangeScale={1} onRemoveRange={() => removeRange("hpf")} title="Cuts the low notes, as a MIDI note (lower lets more through). off = no filter."
          shown={filterOf(track.params, "hpf") === undefined ? "off" : num(filterOf(track.params, "hpf")!)}
          onCommit={(v) => writeParams(setFilter(track.params, "hpf", v))} />
      </div>
      <div className="sx-sample-group">
        <details className="sx-sample-more">
          <summary>More</summary>
          <NumberField label="Decay" unit="beats" range={track.rrandParams.decay} rangeScale={1} onRemoveRange={() => removeRange("decay")} title="How long the level takes to fall from the attack level to the sustain level, in beats."
            shown={num(env.decay)} onCommit={(v) => writeParams(setEnvelope(track.params, "decay", v))} />
          <NumberField label="Sustain" unit="beats" range={track.rrandParams.sustain} rangeScale={1} onRemoveRange={() => removeRange("sustain")} title="How long the sample holds the sustain level, in beats. auto (empty or negative) plays it for the sample's length."
            shown={env.sustain < 0 ? "auto" : num(env.sustain)} emptyWord="auto"
            onCommit={(v) => writeParams(setEnvelope(track.params, "sustain", v))} />
        </details>
      </div>
    </div>
  );
}

/** A window draft: the handle moved by a drag or a key. It stays live only while the song's track is the very object
 *  it started from. Any change to the track (a write, an undo, a new sample, another track) makes a new object, so
 *  the draft is dropped; the same window back after an undo does not revive it. */
type WindowDraft = { track: Track; project: Project; win: Win };

function liveDraft(t: Track, p: Project, d: WindowDraft | null): WindowDraft | null {
  return d && d.track === t && d.project === p ? d : null;
}

/** A random range in the box's own units, low to high: "10–40" for a percentage box. */
function rangeText(range: RrandRange, scale: number): string {
  const lo = Math.min(range[0], range[1]) * scale;
  const hi = Math.max(range[0], range[1]) * scale;
  return `${show(lo)}–${show(hi)}`;
}

/** A box that holds a random range from code: the range read-only, and × to use one value. Displaying it changes nothing. */
function RangeRow({ label, unit, text, onRemove }: { label: string; unit?: string; text: string; onRemove: () => void }) {
  const id = useId();
  return (
    <div className="sx-inspector-option sx-inspector-range" title="Random range from code. Press × to use one value.">
      <label htmlFor={id} className="sx-inspector-name">{label}</label>
      <input id={id} type="text" readOnly aria-label={label} value={text} />
      <span className="sx-inspector-unit">{unit ?? ""}</span>
      <button type="button" className="sx-range-x" aria-label={`Remove random range from ${label}`} title="Use one value" onClick={onRemove}>×</button>
    </div>
  );
}

// Shown as the stored value (float noise trimmed), so a typed 33.33% or 0.0004 beats reads back as typed.
const show = (v: number) => String(Number(v.toPrecision(12)));
const pct = (fraction: number) => show(fraction * 100);
const num = (v: number) => show(v);

/** A number box that keeps what is typed until it is committed (blur or Enter); Escape cancels the typing. */
function NumberField({ label, unit, title, shown, emptyWord, onCommit, range, rangeScale = 1, onRemoveRange }: {
  label: string; unit?: string; title: string; shown: string; emptyWord?: string; onCommit: (value: number) => void;
  range?: RrandRange; rangeScale?: number; onRemoveRange?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (range && onRemoveRange) {
    return <RangeRow label={label} unit={unit} text={rangeText(range, rangeScale)} onRemove={onRemoveRange} />;
  }
  const commit = () => {
    if (draft === null) return;
    const value = parseTyped(draft);
    // An empty box, or the word the field shows for its off/auto (emptyWord), is NaN; the caller reads NaN as that.
    const typed = draft.trim().toLowerCase();
    const empty = emptyWord !== undefined && (typed === "" || typed === emptyWord);
    setDraft(null);
    // Text that is not a number is ignored (an empty box on a field without an off word is ignored too: no no-op edit).
    if (!Number.isNaN(value) || empty) onCommit(value);
  };
  return (
    <label className="sx-inspector-option" title={title}>
      <span className="sx-inspector-name">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft ?? shown}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
      />
      {/* A word in the box (auto, off) has no unit: "auto beats" reads as a number of beats. */}
      <span className="sx-inspector-unit">{Number.isNaN(Number(draft ?? shown)) ? "" : (unit ?? "")}</span>
    </label>
  );
}

/** The sample's length in seconds: the engine's figures, or the decoded file's before the engine has loaded it. */
function secondsOf(sample: string, wave: { duration: number } | undefined): number {
  const f = getSample(sample);
  if (f && f.sample_rate > 0) return f.frames / f.sample_rate;
  return wave?.duration ?? 0;
}

/** The sample's shape from its decoded file, before the engine has loaded it. */
function factsOfWave(wave: { duration: number; channels: number }): SampleFacts {
  return { frames: Math.round(wave.duration * 44100), sample_rate: 44100, channels: wave.channels };
}

/** What the waveform shows for a track: the engine's state, the load, or the window state of its song. */
function useWaveView(track: Track, project: Project): WaveView {
  const load = useSampleWave(track.sample);
  if (load.kind !== "ready") return load;
  // An imported sample the engine has not loaded yet has no engine facts: the decoded file stands in
  // (the webview's decoder resamples to 44.1 kHz). The engine's figures take over once it has loaded it.
  const facts = getSample(track.sample) ?? (isUserSample(track.sample) ? factsOfWave(load.wave) : undefined);
  if (!facts) return { kind: "unknown", name: sampleLabel(project, track.sample) };
  const patterns = project.regions.filter((r) => r.trackId === track.id).map((r) => r.pattern);
  return { kind: "ready", wave: load.wave, state: windowState(track, patterns, project, facts) };
}
