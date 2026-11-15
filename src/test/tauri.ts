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
