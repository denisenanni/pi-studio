// Where a dragged item lands on the Tracks grid. Pure: the component measures where the pointer is (placeAt) and
// these rules decide what that means. Used for Library drags and for files dragged in from Finder alike.

import { MAX_FX_PER_TRACK } from "../engine/mixer";

export type Place = { where: "headers" | "ruler" | "lanes" | "corner" | "outside"; row: number; bar: number };
export type TrackSlot = { id: string; kind: "synth" | "sample"; name: string; fxCount: number };
export type DropItem = { kind: "synth" | "sample" | "fx"; label: string };
/** `swap`: the existing track `trackId` takes the item (its instrument, or as an effect when `fx`). Otherwise a new
 *  track is made at `row` (the bottom) and `bar`. */
export type Landing = { row: number; bar: number; swap: boolean; trackId: string | null; fx: boolean; label: string };
export type Outcome = Landing | { refused: string };

export const WHERE_TO_DROP = "Drop on a track name, the ruler or the space under the tracks.";

/** The grid cell under a point. Rectangles are CSS pixels; `row` counts from the first track. */
export function placeAt(
  x: number, y: number,
  g: {
    headers: { left: number; top: number; right: number; bottom: number };
    lanes: { left: number; top: number; right: number; bottom: number };
    scrollTop: number; scrollLeft: number; barPx: number; grid: number; rulerH: number; trackH: number;
  },
): Place {
  const inside = (r: { left: number; top: number; right: number; bottom: number }) =>
    x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const contentY = y - g.lanes.top + g.scrollTop - g.rulerH;
  if (inside(g.headers)) {
    if (contentY < 0) return { where: "corner", row: 0, bar: 0 };
    return { where: "headers", row: Math.floor(contentY / g.trackH), bar: 0 };
  }
  if (inside(g.lanes)) {
    const contentX = x - g.lanes.left + g.scrollLeft;
    const step = Math.max(g.grid, 1);
    const bar = Math.max(0, Math.floor(contentX / g.barPx / step) * step);
    if (contentY < 0) return { where: "ruler", row: 0, bar };
    return { where: "lanes", row: Math.floor(contentY / g.trackH), bar };
  }
  return { where: "outside", row: 0, bar: 0 };
}

/** What dropping `item` at `place` does. A new track goes at the bottom; a drop on a track name is at bar 1. */
export function trackDropTarget(place: Place, item: DropItem, tracks: TrackSlot[]): Outcome {
  if (place.where === "outside" || place.where === "corner") return { refused: WHERE_TO_DROP };
  const onTrack = place.where === "headers" || place.where === "lanes";
  const t = onTrack && place.row < tracks.length ? tracks[place.row] : undefined;

  if (item.kind === "fx") {
    if (!t) return { refused: "Effects go onto a track, not the ruler or empty space." };
    if (t.fxCount >= MAX_FX_PER_TRACK) return { refused: `${t.name} has as many effects as it can take.` };
    return { row: place.row, bar: 0, swap: true, trackId: t.id, fx: true, label: `Add ${item.label} to ${t.name}` };
  }

  const bar = place.where === "headers" ? 0 : place.bar;
  if (t && t.kind === item.kind) {
    return { row: place.row, bar, swap: true, trackId: t.id, fx: false, label: item.label };
  }
  return { row: tracks.length, bar, swap: false, trackId: null, fx: false, label: item.label };
}

/** What to show while the pointer is over the Tracks area: nothing outside the grid, else the drop's outcome. */
export function dropHintFor(place: Place, item: DropItem, tracks: TrackSlot[]): Outcome | null {
  if (place.where === "outside") return null;
  return trackDropTarget(place, item, tracks);
}
