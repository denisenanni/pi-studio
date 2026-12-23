import { describe, expect, it } from "vitest";
import { capList, groupNotices, MAX_LIST_LINES } from "./noticeList";

describe("groupNotices", () => {
  it("one problem over passes 1 to 4 becomes one line", () => {
    const lines = [1, 2, 3, 4].map((p) => `Random lead, pass ${p}: code lasts 5 beats, pass is 4 beats`);
    expect(groupNotices(lines)).toEqual(["Random lead, passes 1-4: code lasts 5 beats, pass is 4 beats"]);
  });

  it("a single pass keeps the singular word", () => {
    expect(groupNotices(["c1, pass 2: boom"])).toEqual(["c1, pass 2: boom"]);
  });

  it("gaps in the passes are listed, and runs are ranges", () => {
    const lines = [1, 3, 4].map((p) => `c1, pass ${p}: boom`);
    expect(groupNotices(lines)).toEqual(["c1, passes 1, 3-4: boom"]);
  });

  it("different messages or regions stay on their own lines, in first-seen order", () => {
    const lines = ["a, pass 1: x", "b, pass 1: x", "a, pass 2: y", "a, pass 2: x"];
    expect(groupNotices(lines)).toEqual(["a, passes 1-2: x", "b, pass 1: x", "a, pass 2: y"]);
  });

  it("the .rb export's '<name> (bar 1): pass 1: …' form groups too", () => {
    const lines = ["Theory (bar 1): pass 1: no", "Theory (bar 1): pass 2: no"];
    expect(groupNotices(lines)).toEqual(["Theory (bar 1), passes 1-2: no"]);
  });

  it("lines without a pass pass through unchanged", () => {
    expect(groupNotices(["the random table did not load", "Theory: a note holds past the end"]))
      .toEqual(["the random table did not load", "Theory: a note holds past the end"]);
  });

  it("is empty for an empty list", () => {
    expect(groupNotices([])).toEqual([]);
  });
});

describe("capList", () => {
  it("leaves a list of up to the cap as it is", () => {
    const eight = Array.from({ length: MAX_LIST_LINES }, (_, i) => `line ${i}`);
    expect(capList(eight)).toEqual(eight);
  });

  it("past the cap: the first seven, then 'and N more' so the list is the cap long", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `line ${i}`);
    expect(capList(nine)).toEqual([...nine.slice(0, 7), "and 2 more"]);
    expect(capList(nine)).toHaveLength(MAX_LIST_LINES);
  });

  it("counts every line it cut, however many there are", () => {
    const many = Array.from({ length: 40 }, (_, i) => `l${i}`);
    expect(capList(many).at(-1)).toBe("and 33 more");
  });
});
