// Audio FX slots for a track (Inspector). Add / bypass / remove / reorder; params are live.

import { useState } from "react";
import { SYNTH_FX_LIST } from "../data/synthFx";
import { MAX_FX_PER_TRACK } from "../engine/mixer";
import type { Action } from "../project/store";
import { newId, type Track, type TrackFx } from "../project/types";

export function newTrackFx(fxKey: string): TrackFx {
  const def = SYNTH_FX_LIST.find((f) => f.key === fxKey);
  const params: Record<string, number> = { mix: 0.5 };
  for (const p of def?.params ?? []) params[p.key] = p.default;
  return { id: newId("fx"), fxKey, params };
}

const MIX_PARAM = { key: "mix", label: "Mix", doc: "Dry/wet", default: 0.5, min: 0, max: 1, step: 0.01 };

export function FxSlots({ track, dispatch }: { track: Track; dispatch: (a: Action) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const chain = track.fxChain;

  const setChain = (fxChain: TrackFx[], undoable = true) =>
    dispatch({ type: "updateTrack", trackId: track.id, patch: { fxChain }, undoable });
  const patchFx = (id: string, patch: Partial<TrackFx>, undoable = true) =>
    setChain(chain.map((f) => (f.id === id ? { ...f, ...patch } : f)), undoable);
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= chain.length) return;
    const next = [...chain];
    [next[i], next[j]] = [next[j], next[i]];
    setChain(next);
  };

  return (
    <div className="sx-fx">
      <div className="sx-fx-title">Audio FX</div>
      {chain.map((f, i) => {
        const def = SYNTH_FX_LIST.find((d) => d.key === f.fxKey);
        const isOpen = open === f.id;
        return (
          <div key={f.id} className={`sx-fx-slot ${f.bypass ? "bypassed" : ""}`}>
            <div className="sx-fx-row">
              <button
                className={`sx-fx-power ${f.bypass ? "" : "on"}`}
                title={f.bypass ? "Turn on" : "Bypass"}
                onClick={() => patchFx(f.id, { bypass: !f.bypass })}
              />
              <button className="sx-fx-name" onClick={() => setOpen(isOpen ? null : f.id)} title="Show settings">
                {def?.label ?? f.fxKey}
              </button>
              <button className="sx-fx-icon" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
              <button className="sx-fx-icon" title="Move down" disabled={i === chain.length - 1} onClick={() => move(i, 1)}>▼</button>
              <button className="sx-fx-icon" title="Remove" onClick={() => setChain(chain.filter((x) => x.id !== f.id))}>✕</button>
            </div>
            {isOpen && (
              <div className="sx-fx-params">
                {[...(def?.params ?? []), MIX_PARAM].map((p) => {
                  const v = f.params[p.key] ?? p.default;
                  return (
                    <label key={p.key} className="sx-fx-param" title={p.doc}>
                      <span>{p.label}</span>
                      <input
                        type="range" min={p.min} max={p.max} step={p.step} value={v}
                        onPointerDown={() => dispatch({ type: "checkpoint" })}
                        onChange={(e) => patchFx(f.id, { params: { ...f.params, [p.key]: Number(e.target.value) } }, false)}
                        onDoubleClick={() => patchFx(f.id, { params: { ...f.params, [p.key]: p.default } })}
                      />
                      <span className="sx-fx-value">{Number.isInteger(p.step) ? v : v.toFixed(2)}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {chain.length < MAX_FX_PER_TRACK && (
        <select
          className="sx-select sx-fx-add"
          value=""
          onChange={(e) => {
            if (!e.target.value) return;
            const fx = newTrackFx(e.target.value);
            setChain([...chain, fx]);
            setOpen(fx.id);
          }}
        >
          <option value="">+ Add effect…</option>
          {SYNTH_FX_LIST.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
        </select>
      )}
    </div>
  );
}
