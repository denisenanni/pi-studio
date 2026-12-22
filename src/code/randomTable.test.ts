import { describe, expect, it } from "vitest";
import { STREAM_LENGTH } from "./random";
import { RandomTable, createRandomTable, type TableState } from "./randomTable";
import { tauri } from "../test/tauri";

/** A fetch the test resolves or rejects by hand, so the table can be slow or fail. */
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const fullTable = () => new Array<number>(STREAM_LENGTH).fill(0.5);

describe("the random table loader", () => {
  it("is loading until the table arrives, then ready, and tells its listeners", async () => {
    const d = deferred<number[]>();
    const t = new RandomTable(() => d.promise);
    const seen: TableState["status"][] = [];
    t.subscribe((s) => seen.push(s.status));
    const load = t.load();
    expect(t.current.status).toBe("loading");
    expect(t.table()).toBeNull();
    d.resolve(fullTable());
    await load;
    expect(t.current.status).toBe("ready");
    expect(t.table()?.length).toBe(STREAM_LENGTH);
    expect(seen).toEqual(["loading", "ready"]);
  });

  it("a failed load is an error with its message and no table, and a later load retries", async () => {
    const attempts: Array<Promise<number[]>> = [
      Promise.reject(new Error("random table missing (x): run scripts/extract-rand-table.sh")),
      Promise.resolve(fullTable()),
    ];
    const t = new RandomTable(() => attempts.shift()!);
    await t.load();
    expect(t.current).toEqual({ status: "error", message: expect.stringContaining("scripts/extract-rand-table.sh") });
    expect(t.table()).toBeNull();
    await t.load();
    expect(t.current.status).toBe("ready");
  });

  it("a table of the wrong length is an error, never a table of other numbers", async () => {
    const t = new RandomTable(async () => [1, 2, 3]);
    await t.load();
    expect(t.current).toEqual({ status: "error", message: "random table has 3 values, expected 441000" });
    expect(t.table()).toBeNull();
  });

  it("concurrent loads share one request", async () => {
    let calls = 0;
    const d = deferred<number[]>();
    const t = new RandomTable(() => { calls += 1; return d.promise; });
    const a = t.load(), b = t.load();
    d.resolve(fullTable());
    await Promise.all([a, b]);
    expect(calls).toBe(1);
    expect(t.current.status).toBe("ready");
  });

  it("a fetch that throws at once is an error, not a load that never ends", async () => {
    const t = new RandomTable((): Promise<number[]> => { throw new Error("bridge down"); });
    await t.load();
    expect(t.current).toEqual({ status: "error", message: "bridge down" });
  });

  it("a listener that throws does not stop the table from loading or make load() reject", async () => {
    const t = new RandomTable(async () => fullTable());
    t.subscribe(() => { throw new Error("listener bug"); });
    await expect(t.load()).resolves.toBeUndefined();
    expect(t.current.status).toBe("ready");
  });

  it("the app's loader asks the backend for random_table", async () => {
    tauri.handlers.random_table = () => fullTable();
    const t = createRandomTable();
    await t.load();
    expect(t.current.status).toBe("ready");
    expect(tauri.callsTo("random_table")).toHaveLength(1);
    delete tauri.handlers.random_table;
  });
});

describe("random table: a listener's retry (review of M1.4)", () => {
  it("a listener that calls load() after an error starts a new request", async () => {
    let calls = 0;
    const table = new RandomTable(async () => {
      calls++;
      if (calls === 1) throw new Error("first fetch fails");
      return new Array<number>(STREAM_LENGTH).fill(0.5);
    });
    table.subscribe((s) => { if (s.status === "error" && calls === 1) void table.load(); });
    await table.load();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
    expect(table.current.status).toBe("ready");
  });
});

describe("random table: a listener that reacts to loading (review of M1.4 round 3)", () => {
  it("a listener that calls load() while loading joins the one request", async () => {
    let calls = 0;
    let finish!: (v: number[]) => void;
    const table = new RandomTable(() => {
      calls++;
      return new Promise<number[]>((res) => { finish = res; });
    });
    table.subscribe((s) => { if (s.status === "loading") void table.load(); });
    const p = table.load();
    finish(new Array<number>(STREAM_LENGTH).fill(0.5));
    await p;
    expect(calls).toBe(1);
  });
});
