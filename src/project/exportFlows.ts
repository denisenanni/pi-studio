// The export flows that can leave code regions out: warn first (Continue or Cancel), then ask for the
// file, then write it. Plain functions with injected dialogs, so the decisions are tested directly.

import { capList, groupNotices } from "./noticeList";
import { confirmContinue, confirmLeftOut, type Ask } from "./warnings";
import { checkCodeForRb, exportRb } from "./exportRb";
import type { TableState } from "../code/randomTable";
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

export type RbDeps = {
  project: Project;
  /** The random table's state: code that draws numbers needs it. */
  table: TableState;
  ask: Ask;
  pickPath: () => Promise<string | null>;
  write: (path: string, text: string) => Promise<void>;
  onMessage: (text: string, error?: boolean) => void;
};

/** Export as Sonic Pi code. Refusals stop the export and name each region and reason (nothing is saved);
 *  warnings ask Continue or Cancel. Then the save dialog, and the file. */
export async function exportRbFlow(d: RbDeps): Promise<void> {
  const title = "Export as Sonic Pi Code";
  const check = checkCodeForRb(d.project, d.table);
  if (check.refusals.length) {
    await d.ask(`These code regions cannot be exported yet, so nothing was saved:\n\n${capList(groupNotices(check.refusals)).join("\n")}`,
      { title, kind: "warning", buttons: { ok: "OK", cancel: "OK" } });
    return;
  }
  if (check.warnings.length && !(await confirmContinue(d.ask, title, `${capList(groupNotices(check.warnings)).join("\n\n")}\n\nExport anyway?`))) return;
  const target = await d.pickPath();
  if (!target) return;
  try {
    await d.write(target, exportRb(d.project, d.table));
    d.onMessage(`Exported ${target.split("/").pop()}`);
  } catch (err) {
    d.onMessage(`Export failed: ${String(err)}`, true);
  }
}
