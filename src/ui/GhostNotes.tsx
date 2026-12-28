// Read-only view of the notes a code region plays (ghost notes). Nothing here can be edited or clicked.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { ghostOf } from "../code/ghost";
import type { Expansion } from "../code/expand";
import { RANDOM_NEEDS_SONIC_PI, randomTable, type TableState } from "../code/randomTable";
import type { Region, Track } from "../project/types";

const subscribeTable = (cb: () => void) => randomTable.subscribe(() => cb());
const tableState = () => randomTable.current;

/** What the region's code plays right now (its last valid version), and the random table's state. The
 *  editor asks for the table itself, so code that draws numbers does not wait for a Play. */
export function useGhost(region: Region, track: Track, beatsPerBar: number): { exp: Expansion | null; table: TableState } {
  const table = useSyncExternalStore(subscribeTable, tableState);
  useEffect(() => {
    if (table.status === "idle" && region.code) void randomTable.load().catch(() => {});
  }, [table.status, region.code]);
  const exp = useMemo(
    () => ghostOf(region, track, beatsPerBar, randomTable.table()),
    // `table` is the table's state: a change (loaded, failed) recomputes the notes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [table, region.code, region.pattern.bars, region.lengthBars, track.synth, beatsPerBar],
  );
  return { exp, table };
}

/** The ghost notes inside a code region's block on the track (read-only, same height as a pattern preview). */
export function CodeGhostPreview({ region, track, beatsPerBar, lengthBars, widthPx }: {
  region: Region; track: Track; beatsPerBar: number; lengthBars: number; widthPx: number;
}) {
  const { exp, table } = useGhost(region, track, beatsPerBar);
  // The code draws numbers and the installed Sonic Pi has no table: the region says so, and why (its title).
  const needsSonicPi = exp?.status === "loading" && table.status === "error" && table.message === RANDOM_NEEDS_SONIC_PI;
  return <>
    <GhostNotes events={exp?.events ?? []} lengthBeats={lengthBars * beatsPerBar} width={Math.max(1, widthPx)} height={34} />
    {needsSonicPi && <div className="sx-region-warn" title={RANDOM_NEEDS_SONIC_PI}>Needs Sonic Pi</div>}
  </>;
}

/** Ghost notes drawn across `lengthBeats`, pitch up. Empty when there are no notes. */
export function GhostNotes({ events, lengthBeats, width, height }: {
  events: { beat: number; note: number }[]; lengthBeats: number; width: number; height: number;
}) {
  if (!events.length || lengthBeats <= 0) return <svg className="sx-ghost" width="100%" height={height} aria-hidden="true" focusable="false" />;
  const lo = Math.min(...events.map((e) => e.note));
  const hi = Math.max(...events.map((e) => e.note));
  const rows = Math.max(12, hi - lo + 1);
  const row = height / rows;
  const noteW = Math.max(2, (width / lengthBeats) * 0.6);
  return (
    <svg className="sx-ghost" width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false" pointerEvents="none">
      {events.map((e, i) => (
        <rect key={i} className="sx-ghost-note" x={(e.beat / lengthBeats) * width} y={(hi - e.note) * row}
          width={noteW} height={Math.max(2, row - 1)} />
      ))}
    </svg>
  );
}
