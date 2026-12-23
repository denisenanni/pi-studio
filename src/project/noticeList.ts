// The lines that dialogs list (bounce notices, Sonic Pi export refusals and warnings): identical problems
// in several passes become one line, and a long list is cut to a few lines with "and N more", so a dialog
// never grows past the screen and its buttons stay visible.

/** The most lines a dialog lists before it says "and N more". */
export const MAX_LIST_LINES = 8;

const PASS_LINE = /^(.*?)(?:, |: )pass (\d+): (.*)$/;

/** "1-4", "1, 3-4", "2": the pass numbers as a short range list. */
function passRanges(passes: number[]): string {
  const sorted = [...new Set(passes)].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    runs.push(j === i ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return runs.join(", ");
}

/** Lines of the form "<head>, pass N: <message>" (or "<head>: pass N: <message>") that share a head and a
 *  message become one line, "<head>, passes 1-4: <message>". Other lines pass through. First-seen order. */
export function groupNotices(lines: string[]): string[] {
  type Group = { head: string; message: string; passes: number[] } | { line: string };
  const groups: Group[] = [];
  const byKey = new Map<string, Extract<Group, { head: string }>>();
  for (const line of lines) {
    const m = PASS_LINE.exec(line);
    if (!m) { groups.push({ line }); continue; }
    const [, head, pass, message] = m;
    const key = `${head}\u0000${message}`;
    let g = byKey.get(key);
    if (!g) {
      g = { head, message, passes: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.passes.push(Number(pass));
  }
  return groups.map((g) => {
    if ("line" in g) return g.line;
    const one = g.passes.length === 1 && new Set(g.passes).size === 1;
    const label = one ? `pass ${g.passes[0]}` : `passes ${passRanges(g.passes)}`;
    return `${g.head}, ${label}: ${g.message}`;
  });
}

/** The first MAX_LIST_LINES lines, the last of them "and N more" when there are more. */
export function capList(lines: string[], max = MAX_LIST_LINES): string[] {
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max - 1), `and ${lines.length - (max - 1)} more`];
}
