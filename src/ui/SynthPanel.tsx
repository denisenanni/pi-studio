// The instrument of a synth track (Inspector): which synth plays and its parameters — the main
// ones up front, everything else the synthdef accepts under "More". Changes are live: playback
// and the keyboard pick them up from the next note.

import { useMemo, useState } from "react";
import { SYNTHS, findSynth, type SynthParam } from "../data/synths";
import { previewLibrarySynth } from "../engine/preview";
import type { Action } from "../project/store";
import { changeSynth, mainParams, moreParams, paramValue, resetParam, setParam } from "../project/synthParams";
import type { Track } from "../project/types";

const fmt = (v: number, step: number) => (step >= 1 ? String(Math.round(v)) : v.toFixed(2));

export function SynthPanel({ track, dispatch, codeRegions = false }: {
  track: Track; dispatch: (a: Action) => void;
  /** The track has code regions: their code sets the synth parameters of their own notes. */
  codeRegions?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [more, setMore] = useState(false);
  const def = findSynth(track.synth);
  const update = (patch: Partial<Track>, undoable = true) => dispatch({ type: "updateTrack", trackId: track.id, patch, undoable });

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = SYNTHS.filter((s) => !q || s.label.toLowerCase().includes(q) || s.name.includes(q) || s.category.toLowerCase().includes(q));
    const byCategory = new Map<string, typeof SYNTHS>();
    for (const s of shown) byCategory.set(s.category, [...(byCategory.get(s.category) ?? []), s]);
    return [...byCategory.entries()];
  }, [query]);

  const row = (p: SynthParam) => {
    const v = paramValue(track, def!, p.key);
    const changed = p.key in track.params || p.key in track.rrandParams;
    return (
      <label key={p.key} className={`sx-fx-param sx-synth-param ${changed ? "changed" : ""}`} title={`${p.label} (default ${fmt(p.default, p.step)}). Double-click to reset.`}>
        <span>{p.label}</span>
        <input
          type="range" min={p.min} max={p.max} step={p.step} value={v}
          onPointerDown={() => dispatch({ type: "checkpoint" })}
          onChange={(e) => update(setParam(track, p.key, Number(e.target.value)), false)}
          onDoubleClick={() => update(resetParam(track, p.key))}
        />
        <span className="sx-fx-value">{fmt(v, p.step)}</span>
        <button className="sx-fx-icon sx-synth-reset" title="Reset to default" disabled={!changed} onClick={() => update(resetParam(track, p.key))}>↺</button>
      </label>
    );
  };

  return (
    <div className="sx-fx sx-synth">
      <div className="sx-fx-title">Instrument</div>
      {codeRegions && (
        <p className="sx-fx-note">The code of this track's code regions sets their synth parameters. The settings below apply to its other regions.</p>
      )}
      <input className="sx-synth-search" type="search" placeholder="Search synths…" value={query} onChange={(e) => setQuery(e.target.value)} />
      <select
        className="sx-select sx-synth-select"
        value={track.synth}
        title={def?.doc ?? "Not a bundled synth: pick another one"}
        onChange={(e) => {
          update(changeSynth(track, e.target.value));
          previewLibrarySynth(e.target.value);
        }}
      >
        {!def && <option value={track.synth}>{track.synth} (unknown)</option>}
        {groups.map(([category, synths]) => (
          <optgroup key={category} label={category}>
            {synths.map((s) => <option key={s.name} value={s.name} title={s.doc}>{s.label}</option>)}
          </optgroup>
        ))}
        {def && !groups.some(([, ss]) => ss.includes(def)) && <option value={def.name}>{def.label}</option>}
      </select>
      {def && (
        <div className="sx-fx-params sx-synth-params">
          {mainParams(def).map(row)}
          {moreParams(def).length > 0 && (
            <button className="sx-synth-more" onClick={() => setMore(!more)}>{more ? "▾" : "▸"} More ({moreParams(def).length})</button>
          )}
          {more && moreParams(def).map(row)}
        </div>
      )}
    </div>
  );
}
