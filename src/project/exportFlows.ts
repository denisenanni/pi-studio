// The export flows that can leave code regions out: warn first (Continue or Cancel), then ask for the
// file, then write it. Plain functions with injected dialogs, so the decisions are tested directly.

import { confirmLeftOut, type Ask } from "./warnings";
import type { Project } from "./types";

export type ExportDeps = {
  project: Project;
  /** The native dialog (`message` from the dialog plugin). */
  ask: Ask;
  title: string;
  /** What the export does not include, for the warning: "The MIDI export does not include these code regions". */
  sentence: (count: number) => string;
  /** The save dialog; null when cancelled. */
  pickPath: () => Promise<string | null>;
  write: (path: string) => Promise<void>;
  onMessage: (text: string, error?: boolean) => void;
};

export async function exportWithWarning(d: ExportDeps): Promise<void> {
  if (!(await confirmLeftOut(d.ask, d.project, d.title, d.sentence))) return;
  const target = await d.pickPath();
  if (!target) return;
  try {
    await d.write(target);
    d.onMessage(`Exported ${target.split("/").pop()}`);
  } catch (err) {
    d.onMessage(`Export failed: ${String(err)}`, true);
  }
}
