// The sample's waveform in the Inspector, with the part that plays left bright and the rest dimmed, the direction
// shown with its start marker and chevrons, and what keeps a handle from moving. A random Start or Finish is drawn as
// a band: bright where every hit plays, lightly dimmed where only some hits play, dimmed where none can.
// Drawing only: what plays comes from windowState.

import { columnPeaks } from "../project/waveform";
import type { RangeBand, Span, WindowState } from "../project/sampleWindow";
import type { SampleWave } from "../engine/sampleAudio";
import { WindowGrips, type WindowGripsProps } from "./WindowGrips";

export type WaveView =
  | { kind: "engine" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "unknown"; name: string }
  | { kind: "ready"; wave: SampleWave; state: WindowState };

const COLS = 200;
const H = 64;

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

/** The line under the waveform: the part that plays, in the order it plays. Empty when no one part plays. */
export function playLabel(s: WindowState): string {
  if (!s.heard) return "";
  const { from, to, reverse } = s.heard;
  const first = reverse ? to : from;
  const last = reverse ? from : to;
  return `Plays ${reverse ? "backwards" : "forwards"}: ${pct(first)} → ${pct(last)}`;
}

export function Waveform({ view, grips }: { view: WaveView; grips?: WindowGripsProps }) {
  if (view.kind === "engine") return <div className="sx-wave-msg">Waveform: the audio engine is not running.</div>;
  if (view.kind === "loading") return <div className="sx-wave-msg">Loading the waveform…</div>;
  if (view.kind === "error") return <div className="sx-wave-msg">Waveform unavailable: {view.message}.</div>;
  if (view.kind === "unknown") {
    return <div className="sx-wave-msg">Waveform unavailable: {view.name} is not in the engine's samples. The track is silent.</div>;
  }
  const { wave, state } = view;
  const band = state.band;
  const lo = Math.min(state.start, state.finish);
  const hi = Math.max(state.start, state.finish);
  // What is dimmed: outside the part that plays. When that part is not one known value, outside the window.
  const shown = state.heard ?? { from: lo, to: hi };
  const x = (f: number) => f * COLS;
  const lanes = wave.peaks.length;
  const laneH = H / lanes;
  // The span the direction marks run across: the part that plays, else the part every draw plays, else the band.
  const span: Span | null = state.heard ?? (band ? (band.sure ?? band.possible) : null);
  const marks = span && state.reverse !== null ? playMarks(span, state.reverse) : null;
  const locks = (["start", "finish"] as const).flatMap((k) => (state.lock[k] ? [`${k === "start" ? "Start" : "Finish"}: ${state.lock[k]}`] : []));
  return (
    <div className="sx-wave">
      <div className="sx-wave-plot">
      <svg viewBox={`0 0 ${COLS} ${H}`} preserveAspectRatio="none" role="img" style={{ pointerEvents: "none" }}
        aria-label={band ? "Waveform, Start and Finish as random ranges" : `Waveform, ${pct(state.start)} to ${pct(state.finish)}`}>
        {wave.peaks.map((p, ch) => {
          const cols = columnPeaks(p, COLS);
          const mid = ch * laneH + laneH / 2;
          const amp = (laneH / 2) * 0.95;
          let d = "";
          for (let c = 0; c < COLS; c++) {
            d += `M${c + 0.5} ${(mid - cols.max[c] * amp).toFixed(2)}V${(mid - cols.min[c] * amp).toFixed(2)}`;
          }
          return <path key={ch} d={d} className="sx-wave-peak" strokeWidth={0.8} />;
        })}
        {band ? <BandDraw band={band} /> : (
          <>
            <rect className="sx-wave-dim" x={0} y={0} width={x(shown.from)} height={H} />
            <rect className="sx-wave-dim" x={x(shown.to)} y={0} width={COLS - x(shown.to)} height={H} />
          </>
        )}
        {(band ? band.possible !== null : true) && (
          <>
            <line className="sx-wave-edge" x1={x(band ? band.possible!.from : state.start)} x2={x(band ? band.possible!.from : state.start)} y1={0} y2={H} />
            <line className="sx-wave-edge" x1={x(band ? band.possible!.to : state.finish)} x2={x(band ? band.possible!.to : state.finish)} y1={0} y2={H} />
          </>
        )}
        {marks && (
          <>
            {marks.chevrons.map((cx) => <path key={cx} className="sx-wave-chevron" d={chevron(cx, marks.reverse)} />)}
            {state.heard && (
              <>
                <rect className="sx-wave-start" x={marks.startX - 1.5} y={0} width={3} height={H} />
                <path className="sx-wave-start-tip" d={startTip(marks.startX, marks.reverse)} />
              </>
            )}
          </>
        )}
      </svg>
      {grips && <WindowGrips {...grips} />}
      </div>
      {playLabel(state) && <div className="sx-wave-label">{playLabel(state)}</div>}
      {locks.map((l) => <div key={l} className="sx-wave-lock">{l}</div>)}
      {state.notes.map((n) => <div key={n} className="sx-wave-note">{n}</div>)}
    </div>
  );
}

/** The dimming for a random Start or Finish: full dim outside what some draw may play, a light dim where only some do.
 *  Nothing when no part can be drawn truthfully. */
function BandDraw({ band }: { band: RangeBand }) {
  if (!band.possible) return null;
  const p = band.possible;
  const sure = band.sure;
  // Where only some draws play: left of the sure part, and right of it (the whole band when no part is sure).
  const leftEnd = sure ? sure.from : p.to;
  const rightStart = sure ? sure.to : p.to;
  return (
    <>
      <rect className="sx-wave-dim" x={0} y={0} width={p.from * COLS} height={H} />
      <rect className="sx-wave-dim" x={p.to * COLS} y={0} width={COLS - p.to * COLS} height={H} />
      <rect className="sx-wave-dim-partial" x={p.from * COLS} y={0} width={(leftEnd - p.from) * COLS} height={H} />
      <rect className="sx-wave-dim-partial" x={rightStart * COLS} y={0} width={(p.to - rightStart) * COLS} height={H} />
    </>
  );
}

/** Where playback starts (the Finish edge when backwards) and faint chevrons across the part, pointing the way it plays. */
function playMarks(part: Span, reverse: boolean): { startX: number; chevrons: number[]; reverse: boolean } {
  const from = part.from * COLS;
  const to = part.to * COLS;
  const n = 4;
  const chevrons = to - from < 12 ? [] : Array.from({ length: n }, (_, i) => from + ((i + 1) / (n + 1)) * (to - from));
  return { startX: reverse ? to : from, chevrons, reverse };
}

/** A chevron centred on x, pointing right for forwards and left for backwards. */
function chevron(x: number, reverse: boolean): string {
  const m = H / 2;
  const d = reverse ? -1 : 1;
  return `M${x - 3 * d} ${m - 5} L${x + 2 * d} ${m} L${x - 3 * d} ${m + 5}`;
}

/** The small triangle at the top of the play-start edge, pointing into the played part. */
function startTip(x: number, reverse: boolean): string {
  const d = reverse ? -1 : 1;
  return `M${x} 0 L${x + 7 * d} 5 L${x} 10 Z`;
}
