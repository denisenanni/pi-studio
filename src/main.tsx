import React from "react";
import ReactDOM from "react-dom/client";
import { AppShell } from "./ui/AppShell";
import { initEngine } from "./engine/client";

// Boot scsynth in the background as soon as the app opens.
void initEngine();

// PiStudio has its own context menus; hide the webview's Reload/Inspect menu (⌥+right-click keeps it).
window.addEventListener("contextmenu", (e) => {
  if (e.altKey) return;
  const t = e.target as HTMLElement;
  if (t.closest("input, textarea")) return; // keep copy/paste menus in text fields
  e.preventDefault();
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppShell />
  </React.StrictMode>,
);
