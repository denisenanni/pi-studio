// Warnings that ask before the app does something a user may not want (a bounce that will leave
// notes out, an export that drops code regions). The native dialog answers with the button's label.

import type { Project } from "./types";

type Ask = (text: string, opts: { title: string; kind: "warning"; buttons: { ok: string; cancel: string } }) => Promise<string>;

/** Show `text` with Continue and Cancel; true only when the user continues. */
export async function confirmContinue(ask: Ask, title: string, text: string): Promise<boolean> {
  const answer = await ask(text, { title, kind: "warning", buttons: { ok: "Continue", cancel: "Cancel" } });
  return answer === "Continue";
}

/** The names of the song's code regions, in order. */
export function codeRegionNames(p: Project): string[] {
  return p.regions.filter((r) => r.code !== undefined).map((r) => r.name);
}
