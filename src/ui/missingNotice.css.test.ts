// The missing-file notice in the Inspector: its rules must give the text the rows' 10 px inset and the button its
// full width on one line. (A squashed button came from reusing the 18 px icon button.)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
const SOURCE = readFileSync(new URL("./SamplePanel.tsx", import.meta.url), "utf8");

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const m = CSS.match(new RegExp(`(^|\\n)${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[2];
}

describe("the missing-file notice in the Inspector", () => {
  it("the notice has the rows' 10 px left inset", () => {
    expect(rule(".sx-missing")).toMatch(/padding:\s*\S+\s+10px/);
  });

  it("the button is full width, on one line, and is not the 18 px icon button", () => {
    const btn = rule(".sx-missing-btn");
    expect(btn).toMatch(/width:\s*100%/);
    expect(btn).toMatch(/white-space:\s*nowrap/);
    expect(btn).not.toMatch(/width:\s*18px/);
    expect(SOURCE).toContain('className="sx-missing-btn"');
    expect(SOURCE).not.toMatch(/sx-mini-btn[^>]*onClick=\{onLocate\}/);
  });
});
