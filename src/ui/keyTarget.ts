// Key commands must leave typing alone: a letter or Space typed into a field is text, not a shortcut or a note.

/** Whether a key event's target is a window handle (a grip on the sample waveform). A handle takes its own keys: note
 *  keys and the letter shortcuts do not fire from it. Space still plays (the transport takes it). */
export function isHandleTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".sx-wave-grip") !== null;
}

/** Whether a key event's target is a field where typing goes. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLElement && (target.isContentEditable === true || target.getAttribute("contenteditable") === "true"));
}
