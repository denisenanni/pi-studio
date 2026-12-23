import { useState } from "react";
import type { Action } from "../project/store";
import type { Track } from "../project/types";
import { rateControl, rateValue } from "../project/sampleRate";

/** The Inspector's controls for a sample track's own sound. Writes the whole params object (the store
 *  replaces `params` as a whole). */
export function SamplePanel({ track, dispatch }: { track: Track; dispatch: (a: Action) => void }) {
  const { speed, reverse } = rateControl(track.params.rate);
  // The number box keeps what is typed until it is committed (blur or Enter); writing on every key would clamp
  // a half-typed number and move the caret.
  const [draft, setDraft] = useState<string | null>(null);
  const write = (nextSpeed: number, nextReverse: boolean) => {
    const params = { ...track.params };
    const value = rateValue(nextSpeed, nextReverse);
    if (value === undefined) delete params.rate;
    else params.rate = value;
    dispatch({ type: "updateTrack", trackId: track.id, patch: { params } });
  };
  // Once committed the draft is cleared, so a blur that follows an Enter writes nothing.
  const commit = () => {
    if (draft === null) return;
    write(Math.abs(Number.parseFloat(draft)), reverse);
    setDraft(null);
  };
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
          onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
        />
      </label>
      <label className="sx-inspector-option" title="Play the sample backwards (a negative rate).">
        <input type="checkbox" checked={reverse} onChange={(e) => {
          // A speed typed but not committed is the speed Reverse keeps.
          const current = draft !== null ? Math.abs(Number.parseFloat(draft)) : speed;
          setDraft(null);
          write(current, e.target.checked);
        }} />
        Reverse
      </label>
    </div>
  );
}
