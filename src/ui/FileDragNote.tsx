import { useFileNote } from "./fileDrop";

/** The line at the pointer while a file is dragged in or imported (where it can go, or that it is importing). */
export function FileDragNote() {
  const note = useFileNote();
  if (!note) return null;
  return (
    <div className="sx-drag-ghost" role="status" style={{ left: note.x + 14, top: note.y + 14, pointerEvents: "none" }}>
      {note.text}
    </div>
  );
}
