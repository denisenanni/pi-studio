// Loads Sonic Pi's random table from the backend (dev only; see src-tauri/src/engine/rand_table.rs).
// Until it is ready there is no table, and nothing substitutes other numbers: a code region that needs
// it waits (or shows the error). Listeners are told on every change, so a snapshot can be re-sent then.

import { invoke } from "@tauri-apps/api/core";
import { STREAM_LENGTH } from "./random";

export type TableState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; table: Float64Array }
  | { status: "error"; message: string };

export class RandomTable {
  private state: TableState = { status: "idle" };
  private readonly listeners = new Set<(s: TableState) => void>();
  private pending: Promise<void> | null = null;

  constructor(private readonly fetchValues: () => Promise<number[]>) {}

  get current(): TableState {
    return this.state;
  }

  /** The table, or null while it loads or after a failure. */
  table(): Float64Array | null {
    return this.state.status === "ready" ? this.state.table : null;
  }

  subscribe(cb: (s: TableState) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  /** Fetch the table once. Concurrent calls share the request; after a failure a call tries again. */
  load(): Promise<void> {
    if (this.state.status === "ready") return Promise.resolve();
    if (this.pending) return this.pending;
    // A fetch that throws at once becomes an error too, not a load that never ends.
    this.pending = new Promise<number[]>((res) => res(this.fetchValues()))
      .then((values) => {
        this.pending = null;   // before the listeners hear the state: one of them may ask to load again
        if (!Array.isArray(values) || values.length !== STREAM_LENGTH) {
          const n = Array.isArray(values) ? values.length : 0;
          this.set({ status: "error", message: `random table has ${n} values, expected ${STREAM_LENGTH}` });
        } else {
          this.set({ status: "ready", table: Float64Array.from(values) });
        }
      }, (e: unknown) => {
        this.pending = null;
        this.set({ status: "error", message: e instanceof Error ? e.message : String(e) });
      });
    // After `pending` is set: a listener that calls load() in reply to "loading" joins this request.
    this.set({ status: "loading" });
    return this.pending;
  }

  private set(s: TableState) {
    this.state = s;
    // One listener's bug must not stop the others, or make load() reject.
    for (const cb of this.listeners) {
      try { cb(s); } catch (e) { console.error("[random table] listener", e); }
    }
  }
}

/** What the user is told when the installed Sonic Pi has no usable table (the backend's message, too). */
export const RANDOM_NEEDS_SONIC_PI = "Random functions need Sonic Pi installed on this Mac";

/** The app's loader: the backend's `random_table` command. */
export function createRandomTable(): RandomTable {
  return new RandomTable(() => invoke<number[]>("random_table"));
}

/** The one table the app uses. */
export const randomTable = createRandomTable();
