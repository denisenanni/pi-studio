// Warnings that ask before the app does something a user may not want (a bounce that will leave
// notes out, an export that drops code regions). The native dialog answers with the button's label.

import { capList } from "./noticeList";
import type { Project } from "./types";

export type Ask = (text: string, opts: { title: string; kind: "warning"; buttons: { ok: string; cancel: string } }) => Promise<string>;

/** Show `text` with Continue and Cancel; true only when the user continues. */
export async function confirmContinue(ask: Ask, title: string, text: string): Promise<boolean> {
  const answer = await ask(text, { title, kind: "warning", buttons: { ok: "Continue", cancel: "Cancel" } });
  return answer === "Continue";
}

/** The names of the song's code regions, in order. */
export function codeRegionNames(p: Project): string[] {
  return p.regions.filter((r) => r.code !== undefined).map((r) => r.name);
}

/** Before an export that cannot carry the song's code regions: name the ones it leaves out and ask.
 *  `sentence` says what the export does not include, for one region or for several (by the count).
 *  True when nothing is left out, or the user continues. */
export async function confirmLeftOut(ask: Ask, p: Project, title: string, sentence: (count: number) => string): Promise<boolean> {
  const names = codeRegionNames(p);
  if (names.length === 0) return true;
  return confirmContinue(ask, title, `${sentence(names.length)}: ${capList(names).join(", ")}.\n\nExport without them?`);
}
