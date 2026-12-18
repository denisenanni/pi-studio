// Fake Tauri backend for tests: records every `invoke` and answers through per-command handlers.

export type Call = { cmd: string; args: Record<string, unknown> };
type Handler = (args: Record<string, unknown>) => unknown;

export const tauri = {
  calls: [] as Call[],
  handlers: {} as Record<string, Handler>,
  /** Forget recorded calls and handlers (run in beforeEach). */
  reset() {
    this.calls = [];
    this.handlers = {};
  },
  /** Event listeners registered with `listen`, by event name. */
  listeners: {} as Record<string, Array<(e: { payload: unknown }) => void>>,
  /** Register a listener (what the mocked `listen` does). Returns the unlisten function. */
  subscribe(name: string, cb: (e: { payload: unknown }) => void): () => void {
    (this.listeners[name] ??= []).push(cb);
    return () => { this.listeners[name] = (this.listeners[name] ?? []).filter((f) => f !== cb); };
  },
  /** Fire an event from the "backend" to every listener of that name. */
  emit(name: string, payload: unknown) {
    for (const cb of this.listeners[name] ?? []) cb({ payload });
  },
  /** Calls to one command, oldest first. */
  callsTo(cmd: string): Record<string, unknown>[] {
    return this.calls.filter((c) => c.cmd === cmd).map((c) => c.args);
  },
};

export async function fakeInvoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
  tauri.calls.push({ cmd, args });
  const h = tauri.handlers[cmd];
  return h ? h(args) : undefined;
}
