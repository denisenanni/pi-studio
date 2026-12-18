import { useEffect, useState } from "react";
import { getEngine, getEngineError, initEngine, onEngineState } from "../engine/client";

export type EngineStatusKind = "booting" | "ready" | "error";

const RETRIES = 5;
const RETRY_MS = 1500;

/** Tracks the native engine boot started in main.tsx; retries a few times if a boot fails. */
export function useEngineStatus(): { kind: EngineStatusKind; error: string | null } {
  const [state, setState] = useState<{ kind: EngineStatusKind; error: string | null }>(() =>
    getEngine() ? { kind: "ready", error: null } : { kind: "booting", error: null },
  );

  // Follows every later change too: a restart (booting, then ready) or a failed one (error).
  useEffect(() => onEngineState(() => {
    const err = getEngineError();
    setState(getEngine() ? { kind: "ready", error: null } : err ? { kind: "error", error: err } : { kind: "booting", error: null });
  }), []);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const attempt = (n: number) => {
      initEngine().then(() => {
        if (!alive) return;
        if (getEngine()) { setState({ kind: "ready", error: null }); return; }
        if (n < RETRIES) {
          setState({ kind: "booting", error: getEngineError() });
          timer = window.setTimeout(() => attempt(n + 1), RETRY_MS);
        } else {
          setState({ kind: "error", error: getEngineError() });
        }
      });
    };
    attempt(1);
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  return state;
}
