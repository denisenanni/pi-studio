// Tiny observable values for things that change every frame (playhead, meters). Components read
// them with `useLive`, so only the small part that shows the value re-renders — not the whole app.

import { useSyncExternalStore } from "react";

export type Live<T> = {
  get(): T;
  set(v: T): void;
  subscribe(cb: () => void): () => void;
};

export function createLive<T>(initial: T): Live<T> {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v) => {
      if (Object.is(v, value)) return;
      value = v;
      for (const cb of subs) cb();
    },
    subscribe: (cb) => {
      subs.add(cb);
      return () => { subs.delete(cb); };
    },
  };
}

/** Subscribe to a live value. `select` must return a primitive (or a stable reference). */
export function useLive<T, S = T>(live: Live<T>, select?: (v: T) => S): S {
  const get = () => (select ? select(live.get()) : (live.get() as unknown as S));
  return useSyncExternalStore(live.subscribe, get, get);
}
