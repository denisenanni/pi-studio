import { useState } from "react";
import type { Action } from "../project/store";
import type { Track } from "../project/types";
import { parseTyped, rateControl, rateValue, setWindow, windowOf } from "../project/sampleRate";

/** The Inspector's controls for a sample track's own sound. Writes the whole params object (the store
 *  replaces `params` as a whole). */
export function SamplePanel({ track, dispatch }: { track: Track; dispatch: (a: Action) => void }) {
  const { speed, reverse } = rateControl(track.params.rate);
  // The Rate box keeps what is typed until it is committed (blur or Enter). Reverse needs that typed speed too.
  const [draft, setDraft] = useState<string | null>(null);
  const writeParams = (params: Record<string, number>) => dispatch({ type: "updateTrack", trackId: track.id, patch: { params } });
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
    write(Math.abs(parseTyped(draft)), reverse);
    setDraft(null);
  };
  const bounds = windowOf(track.params);
  return (
    <div className="sx-sample-panel">
      <label className="sx-inspector-option" title="Playback speed. 1 is the sample as recorded; 2 is an octave up and twice as fast.">
        Rate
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
      </label>
      <label className="sx-inspector-option" title="Play the sample backwards (a negative rate).">
        <input type="checkbox" checked={reverse} onChange={(e) => {
          // A speed typed but not committed is the speed Reverse keeps.
          const current = draft !== null ? Math.abs(parseTyped(draft)) : speed;
          setDraft(null);
          write(current, e.target.checked);
        }} />
        Reverse
      </label>
      <PercentField label="Start" title="Where playback starts, as a percentage of the sample. Start is kept below Finish."
        shown={bounds.start} onCommit={(pct) => writeParams(setWindow(track.params, { start: pct / 100 }))} />
      <PercentField label="Finish" title="Where playback ends, as a percentage of the sample."
        shown={bounds.finish} onCommit={(pct) => writeParams(setWindow(track.params, { finish: pct / 100 }))} />
    </div>
  );
}

/** A percentage box: keeps what is typed until it is committed (blur or Enter). */
function PercentField({ label, title, shown, onCommit }: { label: string; title: string; shown: number; onCommit: (pct: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const pct = parseTyped(draft);
    setDraft(null);
    if (Number.isFinite(pct)) onCommit(pct);
  };
  return (
    <label className="sx-inspector-option" title={title}>
      {label} %
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft ?? String(Math.round(shown * 1000) / 10)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
      />
    </label>
  );
}
