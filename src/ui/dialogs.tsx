// Dialogs the app asks in place of the system's: the same look as every other dialog (Modal).
// `askDialog` resolves with the chosen button's value; `DialogHost` (mounted once, in AppShell) shows them,
// one after another.

import { useEffect, useReducer } from "react";
import { Modal, type ModalButton } from "./Modal";
import type { Ask } from "../project/warnings";

export type DialogRequest = { title: string; body: string; list?: string[]; buttons: ModalButton[] };
type Entry = { id: number; req: DialogRequest; done: (value: string) => void };
let nextId = 1;

const queue: Entry[] = [];
let listener: (() => void) | null = null;

export function askDialog(req: DialogRequest): Promise<string> {
  return new Promise((done) => {
    // Nothing is showing it: answer with the cancel button rather than wait forever.
    if (!listener) {
      done(req.buttons.find((b) => b.cancel)?.value ?? req.buttons[req.buttons.length - 1].value);
      return;
    }
    queue.push({ id: nextId++, req, done });
    listener();
  });
}

/** The `Ask` the export and bounce warnings take: the same answers as the system dialog gave. */
export const appAsk: Ask = (text, opts) => {
  const two = opts.buttons.ok !== opts.buttons.cancel;
  const buttons: ModalButton[] = two
    ? [{ label: opts.buttons.cancel, value: "cancel", cancel: true }, { label: opts.buttons.ok, value: "ok", primary: true }]
    : [{ label: opts.buttons.ok, value: "ok", primary: true }];
  return askDialog({ title: opts.title, body: text, buttons }).then((v) => (v === "ok" ? opts.buttons.ok : opts.buttons.cancel));
};

export function DialogHost() {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    listener = bump;
    return () => { listener = null; };
  }, []);
  const current = queue[0];
  if (!current) return null;
  return (
    <Modal
      key={current.id}   // a new dialog is a new Modal: it takes focus on its own primary button
      title={current.req.title}
      body={current.req.body}
      list={current.req.list}
      buttons={current.req.buttons}
      onChoose={(value) => {
        queue.shift();
        current.done(value);
        bump();
      }}
    />
  );
}
