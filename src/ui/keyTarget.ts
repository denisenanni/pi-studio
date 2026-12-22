// Key commands must leave typing alone: a letter or Space typed into a field is text, not a shortcut or a note.

/** Whether a key event's target is a field where typing goes. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLElement && (target.isContentEditable === true || target.getAttribute("contenteditable") === "true"));
}
