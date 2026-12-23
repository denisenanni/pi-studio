// A dialog over the dimmed app, in the app's own dark style (the bounce overlay's scrim and box).
// Enter takes the primary button; Esc takes the cancel button (the one flagged `cancel`, else the first
// non-primary one, else the only one). Tab stays inside the dialog. Focus returns to where it was on close,
// and keys do not reach the app's shortcuts while the dialog is open.

import { useEffect, useRef } from "react";

export type ModalButton = { label: string; value: string; primary?: boolean; cancel?: boolean };

// How many dialogs are open. Key handlers that listen on the window before the dialog does (the piano roll,
// the keyboard panel) check this and stand aside.
let openDialogs = 0;
export function isDialogOpen(): boolean {
  return openDialogs > 0;
}

export function Modal({ title, body, list, buttons, onChoose }: {
  title: string;
  body: string;
  list?: string[];
  buttons: ModalButton[];
  onChoose: (value: string) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const primary = buttons.find((b) => b.primary) ?? buttons[buttons.length - 1];
  const cancel = buttons.find((b) => b.cancel) ?? buttons.find((b) => !b.primary) ?? primary;

  // Focus the primary button; give focus back when the dialog closes.
  useEffect(() => {
    openDialogs++;
    return () => { openDialogs--; };
  }, []);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    boxRef.current?.querySelector<HTMLButtonElement>("button[data-primary]")?.focus();
    return () => before?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();   // the app's shortcuts wait for the dialog to close
      if (e.key === "Escape") {
        e.preventDefault();
        onChoose(cancel.value);
      } else if (e.key === "Enter") {
        e.preventDefault();
        onChoose(primary.value);
      } else if (e.key === "Tab") {
        const items = [...(boxRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = i < 0 ? 0 : (i + (e.shiftKey ? items.length - 1 : 1)) % items.length;
        items[next].focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onChoose, primary, cancel]);

  return (
    <div className="sx-scrim">
      <div className="sx-modal-box" role="dialog" aria-modal="true" aria-label={title} ref={boxRef}>
        <div className="sx-modal-title">{title}</div>
        <div className="sx-modal-body">{body}</div>
        {list && list.length > 0 && (
          <ul className="sx-modal-list">{list.map((l) => <li key={l}>{l}</li>)}</ul>
        )}
        <div className="sx-modal-actions">
          {buttons.map((b) => (
            <button key={b.value} type="button" className={`sx-modal-btn ${b.primary ? "primary" : ""}`}
              data-primary={b.primary ? "" : undefined} onClick={() => onChoose(b.value)}>{b.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
