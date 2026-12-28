import { describe, expect, it } from "vitest";
import { createOpenRequests } from "./openRequests";

/** A fake of the Rust queue plus the UI's "open the first file" step. */
function fakeApp(openDelay?: (path: string) => Promise<void> | undefined) {
  const queue: string[] = [];
  const opened: Array<[string, number]> = [];
  return {
    queue,
    opened,
    take: async () => queue.splice(0),
    openFirst: async (path: string, skipped: number) => {
      opened.push([path, skipped]);
      await openDelay?.(path);
      return true;
    },
  };
}

async function waitUntil(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 1));
  if (!cond()) throw new Error("condition never became true");
}

describe("open requests from Finder", () => {
  it("a file queued while the app starts is opened by finishLaunch, not before", async () => {
    const app = fakeApp();
    const requests = createOpenRequests(app.take, app.openFirst);
    app.queue.push("/Users/me/A.pistudio");
    await requests.request();
    expect(app.opened).toEqual([]);
    expect(await requests.finishLaunch()).toBe(true);
    expect(app.opened).toEqual([["/Users/me/A.pistudio", 0]]);
  });

  it("with nothing queued at launch, finishLaunch says so (the last song may open)", async () => {
    const app = fakeApp();
    expect(await createOpenRequests(app.take, app.openFirst).finishLaunch()).toBe(false);
  });

  it("after launch, a request opens the queued file", async () => {
    const app = fakeApp();
    const requests = createOpenRequests(app.take, app.openFirst);
    await requests.finishLaunch();
    app.queue.push("/Users/me/B.pistudio");
    await requests.request();
    expect(app.opened).toEqual([["/Users/me/B.pistudio", 0]]);
  });

  it("several files at once: the first opens and the rest are counted, not silently dropped", async () => {
    const app = fakeApp();
    const requests = createOpenRequests(app.take, app.openFirst);
    app.queue.push("/Users/me/A.pistudio", "/Users/me/B.pistudio", "/Users/me/C.pistudio");
    await requests.finishLaunch();
    expect(app.opened).toEqual([["/Users/me/A.pistudio", 2]]);
  });

  it("a file that arrives while another is opening is opened next, not lost", async () => {
    let release: () => void = () => {};
    const app = fakeApp((path) => (path === "/Users/me/A.pistudio" ? new Promise<void>((r) => (release = r)) : undefined));
    const requests = createOpenRequests(app.take, app.openFirst);
    app.queue.push("/Users/me/A.pistudio");
    const launch = requests.finishLaunch();
    await waitUntil(() => app.opened.length === 1); // A is still opening
    app.queue.push("/Users/me/B.pistudio");
    const second = requests.request();
    release();
    await launch;
    await second;
    expect(app.opened.map(([p]) => p)).toEqual(["/Users/me/A.pistudio", "/Users/me/B.pistudio"]);
  });

  it("a request that arrives during launch is held until launch finishes, then opened once", async () => {
    const app = fakeApp();
    const requests = createOpenRequests(app.take, app.openFirst);
    app.queue.push("/Users/me/A.pistudio");
    await requests.request(); // during launch: ignored here, left queued
    expect(app.opened).toEqual([]);
    expect(await requests.finishLaunch()).toBe(true);
    expect(app.opened).toEqual([["/Users/me/A.pistudio", 0]]);
  });

  it("a queue that fails to answer counts as empty", async () => {
    const requests = createOpenRequests(async () => { throw new Error("ipc"); }, async () => true);
    expect(await requests.finishLaunch()).toBe(false);
  });
});

describe("a file that cannot open at launch", () => {
  it("finishLaunch resolves false, so the launch goes on to the last song", async () => {
    const requests = createOpenRequests(async () => ["/work/bad.txt"], async () => false);
    expect(await requests.finishLaunch()).toBe(false);
  });
});
