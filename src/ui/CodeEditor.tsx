// The editor for a code region: the code text, the pass length, a new seed, the parse or run status, and the
// ghost notes the code plays. Text is sent to the project 300 ms after the last keystroke (one undo step per
// burst); every save, play, bounce and export, a region switch and unmount send it first.

import { compile } from "../code/interp";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CodeError, parse } from "../code/parser";
import { registerPendingEdit } from "../project/pendingEdits";
import type { Action } from "../project/store";
import type { Project, Region, Track } from "../project/types";
import { GhostNotes, useGhost } from "./GhostNotes";
import { newSeed } from "../code/ghost";
import { codeToNotes, conversionBasis, type ToNotes } from "../code/toNotes";
import { RANDOM_NEEDS_SONIC_PI, randomTable } from "../code/randomTable";
import { convertDialog } from "./convertText";
import { Modal } from "./Modal";

function parses(source: string): boolean {
  try {
    compile(source);
    return true;
  } catch {
    return false;
  }
}

export const APPLY_MS = 300;
const PASS_OPTIONS = [1, 2, 4, 8];

function parseError(source: string): CodeError | Error | null {
  try {
    parse(source);
    return null;
  } catch (err) {
    return err instanceof CodeError ? err : new Error(String(err));
  }
}

export function CodeEditor({ project, region, track, dispatch }: {
  project: Project; region: Region; track: Track; dispatch: (a: Action) => void;
}) {
  const code = region.code!;
  const bpb = project.timeSignature[0];
  const [converting, setConverting] = useState<ToNotes | null>(null);
  const [stale, setStale] = useState<string | null>(null);   // why the last Convert did nothing
  const [draft, setDraft] = useState(code.source);
  const draftRef = useRef(draft);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Send the pending text now. `sync` makes the project current at once (before a save or play reads it).
  const flushNow = (sync: boolean) => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!pending.current) return;
    pending.current = false;
    const send = () => dispatch({ type: "setCode", regionId: region.id, source: draftRef.current });
    if (sync) flushSync(send); else send();
  };
  const flushRef = useRef(flushNow);
  flushRef.current = flushNow;

  // Registered for the whole time this editor is open; the region is keyed, so it never switches under it.
  useEffect(() => registerPendingEdit(() => flushRef.current(true)), []);
  // Region switch (the key changes) and unmount send what is typed.
  useEffect(() => () => flushRef.current(false), []);

  // Undo or another region's edit changed the stored code while no text is pending: show it.
  useEffect(() => {
    if (!pending.current && code.source !== draftRef.current) {
      draftRef.current = code.source;
      setDraft(code.source);
    }
  }, [code.source]);

  const error = useMemo(() => parseError(draft), [draft]);
  const savedParses = useMemo(() => code.valid !== null && parses(code.valid), [code.valid]);
  const { exp, table } = useGhost(region, track, bpb);

  const onChange = (value: string) => {
    setConverting(null);   // a dialog about older code must not stay open
    draftRef.current = value;
    setDraft(value);
    pending.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => flushRef.current(true), APPLY_MS);
  };

  const status = (() => {
    if (error) {
      // Saved code from an earlier version may no longer parse: then nothing plays.
      const tail = !savedParses ? "silent until it is valid" : "the last valid code keeps playing";
      return { bad: true, text: `Not valid yet: ${error.message}. ${tail[0].toUpperCase()}${tail.slice(1)}.` };
    }
    if (exp?.status === "loading" && table.status === "error") {
      return { bad: true, text: table.message === RANDOM_NEEDS_SONIC_PI ? table.message : `The random table did not load: ${table.message}` };
    }
    if (exp?.status === "loading") return { bad: false, text: "Preparing the random table…" };
    if (exp?.status === "silent") return { bad: true, text: "This code has never been valid: the region is silent." };
    if (exp?.error) return { bad: true, text: exp.error };
    const p = exp?.passErrors[0];
    if (p) return { bad: true, text: `Pass ${p.pass + 1}: ${p.message}` };
    return { bad: false, text: "Valid." };
  })();

  return (
    <>
      <div className="sx-panel-header sx-editor-header">
        <div className="sx-tabs"><span className="sx-tab on">Code</span></div>
        <span className="sx-editor-title" style={{ ["--rc" as string]: track.color }}>{region.name} · {track.synth}</span>
        <label className="sx-toolbar-group" style={{ marginLeft: "auto" }}>
          <span>Pass</span>
          <select className="sx-select" value={region.pattern.bars} onChange={(e) => {
            flushRef.current(true);
            const bars = Number(e.target.value);
            dispatch({ type: "updatePattern", regionId: region.id, pattern: {
              ...region.pattern, bars, steps: Math.round((bars * region.pattern.steps) / region.pattern.bars),
            } });
          }}>
            {PASS_OPTIONS.map((b) => <option key={b} value={b}>{b} bar{b > 1 ? "s" : ""}</option>)}
          </select>
        </label>
        <span className="sx-code-seed">Seed {code.seed}</span>
        <button type="button" className="sx-btn" onClick={() => {
          flushRef.current(true);
          dispatch({ type: "setCodeSeed", regionId: region.id, seed: newSeed(code.seed) });
        }}>New seed</button>
        <button type="button" className="sx-btn" onClick={() => {
          // The code as it is now: the draft is what the flush saves, and it is valid only if it parses.
          flushRef.current(true);
          const draftNow = draftRef.current;
          if (!parses(draftNow)) {
            setConverting({ ok: false, refusals: ["the code does not parse: fix it first (the last valid code is not converted)"] });
            return;
          }
          const current: Region = { ...region, code: { ...code, valid: draftNow } };
          const now: Project = { ...project, regions: project.regions.map((x) => (x.id === region.id ? current : x)) };
          setStale(null);
          setConverting(codeToNotes(now, current, track, randomTable.current));
        }}>Convert to notes</button>
      </div>
      <div className="sx-panel-body sx-code-body">
        <textarea className="sx-code-text" aria-label="Code" data-code-text="" value={draft} spellCheck={false}
          autoCapitalize="off" autoCorrect="off" wrap="off"
          onChange={(e) => onChange(e.target.value)} />
        <div className={`sx-code-status ${status.bad || stale ? "bad" : ""}`} role="status">{stale ?? status.text}</div>
        {converting && (() => {
          const d = convertDialog(converting, region, track);
          const buttons = d.refused
            ? [{ label: "OK", value: "ok", primary: true, cancel: true }]
            : [{ label: "Cancel", value: "cancel", cancel: true }, { label: "Convert", value: "convert", primary: true }];
          return (
            <Modal title={d.title} body={d.body} list={d.list} buttons={buttons} onChoose={(value) => {
              if (value === "convert" && converting.ok) {
                // The conversion was worked out for the song as it was when the dialog opened: if that has changed, say so.
                if (converting.basis !== conversionBasis(project, region, track)) {
                  setStale("The song changed while the dialog was open: convert again.");
                } else {
                  setStale(null);
                  dispatch({ type: "convertCodeToNotes", regionId: region.id, conversion: converting });
                }
              }
              setConverting(null);
            }} />
          );
        })()}
        <div className="sx-code-ghost">
          <span className="sx-code-ghost-label">Notes the code plays (read-only)</span>
          <GhostNotes events={exp?.events ?? []} lengthBeats={region.lengthBars * bpb} width={600} height={64} />
        </div>
      </div>
    </>
  );
}
