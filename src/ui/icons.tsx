// PiStudio icon set — simple original stroke icons (24×24 viewBox).

import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;
const base = (p: P) => ({
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  ...p,
});

export const IconToStart = (p: P) => (
  <svg {...base(p)}><path d="M6 5v14" /><path d="M18 6l-9 6 9 6z" fill="currentColor" /></svg>
);
export const IconPlay = (p: P) => (
  <svg {...base(p)}><path d="M7 5l12 7-12 7z" fill="currentColor" /></svg>
);
export const IconStop = (p: P) => (
  <svg {...base(p)}><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" /></svg>
);
export const IconRecord = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="6.5" fill="currentColor" /></svg>
);
export const IconCycle = (p: P) => (
  <svg {...base(p)}><path d="M4 12a6 6 0 0 1 6-6h8" /><path d="M15 3l3 3-3 3" /><path d="M20 12a6 6 0 0 1-6 6H6" /><path d="M9 21l-3-3 3-3" /></svg>
);
export const IconMetronome = (p: P) => (
  <svg {...base(p)}><path d="M9 3h6l4 18H5z" /><path d="M12 16l5-9" /></svg>
);
export const IconLibrary = (p: P) => (
  <svg {...base(p)}><rect x="4" y="4" width="4" height="16" rx="1" /><rect x="10" y="4" width="4" height="16" rx="1" /><path d="M16.5 5l3.5 14" /></svg>
);
export const IconInspector = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="8" /><path d="M12 11v6" /><circle cx="12" cy="7.8" r="0.6" fill="currentColor" /></svg>
);
export const IconMixer = (p: P) => (
  <svg {...base(p)}><path d="M6 4v16M12 4v16M18 4v16" /><rect x="4" y="13" width="4" height="3" rx="1" fill="currentColor" /><rect x="10" y="7" width="4" height="3" rx="1" fill="currentColor" /><rect x="16" y="11" width="4" height="3" rx="1" fill="currentColor" /></svg>
);
export const IconEditor = (p: P) => (
  <svg {...base(p)}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M6 9h4M9 12h5M13 15h5" /></svg>
);
export const IconSynth = (p: P) => (
  <svg {...base(p)}><rect x="3" y="6" width="18" height="12" rx="1.5" /><path d="M7 6v7M11 6v7M15 6v7M19 6v7" /><path d="M7 13v5M11 13v5M15 13v5" /></svg>
);
export const IconDrum = (p: P) => (
  <svg {...base(p)}><ellipse cx="12" cy="8" rx="8" ry="3" /><path d="M4 8v8c0 1.7 3.6 3 8 3s8-1.3 8-3V8" /><path d="M8 3l3 5M16 3l-3 5" /></svg>
);
export const IconPlus = (p: P) => (
  <svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>
);
export const IconExport = (p: P) => (
  <svg {...base(p)}><path d="M12 4v11" /><path d="M8 8l4-4 4 4" /><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></svg>
);
export const IconKeys = (p: P) => (
  <svg {...base(p)}><rect x="3" y="6" width="18" height="12" rx="1.5" /><path d="M7.5 6v12M12 6v12M16.5 6v12" /><path d="M5.8 6v6h3.4V6M14.3 6v6h3.4V6" fill="currentColor" /></svg>
);
