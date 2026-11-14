import { useEffect, useMemo, useRef, useState } from "react";
import { SYNTHS } from "../data/synths";
import { SAMPLE_GROUPS } from "../data/samples";
import { SYNTH_FX_LIST } from "../data/synthFx";
import { previewLibrarySample, previewLibrarySynth, stopLibraryPreview } from "../engine/preview";
import { emitLibraryDrag, type LibraryItem } from "./libraryDrag";

const DRAG_THRESHOLD_PX = 4;

export function Library({ width }: { width: number }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{ item: LibraryItem; x: number; y: number } | null>(null);
  const activeRef = useRef<string | null>(null);
  const pending = useRef<{ item: LibraryItem; x0: number; y0: number; dragging: boolean } | null>(null);
  const q = query.trim().toLowerCase();

  const synths = useMemo(() => SYNTHS.filter((s) => !q || s.label.toLowerCase().includes(q) || s.name.includes(q)), [q]);
  const groups = useMemo(
    () => SAMPLE_GROUPS.map((g) => ({ ...g, samples: g.samples.filter((s) => !q || s.name.includes(q)) })).filter((g) => g.samples.length > 0),
    [q],
  );
  const fx = useMemo(() => SYNTH_FX_LIST.filter((f) => !q || f.label.toLowerCase().includes(q)), [q]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const p = pending.current;
      if (!p) return;
      if (!p.dragging && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < DRAG_THRESHOLD_PX) return;
      p.dragging = true;
      setGhost({ item: p.item, x: e.clientX, y: e.clientY });
      emitLibraryDrag({ phase: "move", item: p.item, clientX: e.clientX, clientY: e.clientY });
    };
    const onUp = (e: PointerEvent) => {
      const p = pending.current;
      if (!p) return;
      pending.current = null;
      if (p.dragging) {
        setGhost(null);
        emitLibraryDrag({ phase: e.type === "pointercancel" ? "cancel" : "drop", item: p.item, clientX: e.clientX, clientY: e.clientY });
        return;
      }
      // Plain click: audition (click the playing item again to stop it).
      const key = `${p.item.kind}:${p.item.name}`;
      if (p.item.kind === "fx") return;
      // (Side effects stay outside the state updater — StrictMode runs updaters twice.)
      if (activeRef.current === key && p.item.kind === "sample") {
        stopLibraryPreview();
        activeRef.current = null;
      } else {
        if (p.item.kind === "synth") previewLibrarySynth(p.item.name);
        else previewLibrarySample(p.item.name);
        activeRef.current = key;
      }
      setActive(activeRef.current);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  const itemProps = (item: LibraryItem) => ({
    className: `sx-list-item draggable ${active === `${item.kind}:${item.name}` ? "active" : ""}`,
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault(); // no text selection while dragging
      pending.current = { item, x0: e.clientX, y0: e.clientY, dragging: false };
    },
  });

  return (
    <aside className="sx-panel sx-library" style={{ width }}>
      <div className="sx-panel-header">Library</div>
      <input className="sx-search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="sx-panel-hint">Click to hear · drag into Tracks</div>
      <div className="sx-panel-body">
        <div className="sx-list-section">Synths · {synths.length}</div>
        {synths.map((s) => (
          <div key={s.name} title={s.doc} {...itemProps({ kind: "synth", name: s.name, label: s.label })}>{s.label}</div>
        ))}
        <div className="sx-list-section">Samples</div>
        {groups.map((g) => (
          <div key={g.category}>
            <div className="sx-list-item" style={{ color: "var(--sx-text-dim)", paddingLeft: 12 }}>{g.category}</div>
            {g.samples.map((s) => (
              <div key={s.name} style={{ paddingLeft: 24 }} {...itemProps({ kind: "sample", name: s.name, label: s.name })}>{s.name}</div>
            ))}
          </div>
        ))}
        <div className="sx-list-section">Effects · {fx.length}</div>
        {fx.map((f) => <div key={f.key} title="Drag onto a track to add this effect" {...itemProps({ kind: "fx", name: f.key, label: f.label })}>{f.label}</div>)}
      </div>
      {ghost && (
        <div className="sx-drag-ghost" style={{ left: ghost.x + 12, top: ghost.y + 8 }}>
          {ghost.item.kind === "synth" ? "♪ " : ghost.item.kind === "fx" ? "✦ " : "◼ "}{ghost.item.label}
        </div>
      )}
    </aside>
  );
}
