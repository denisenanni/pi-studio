// Note names for the piano roll. A whole pitch is its name; a fractional one (a rrand or makam pitch,
// kept exact) is its nearest note with the cents off it, so the label never shows "undefined".
export const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];

export function midiName(m: number): string {
  const whole = Math.round(m);
  const name = `${NOTE_NAMES[((whole % 12) + 12) % 12]}${Math.floor(whole / 12) - 1}`;
  const cents = Math.round((m - whole) * 100);
  if (cents === 0) return name;
  return `${name} ${cents > 0 ? "+" : "−"}${Math.abs(cents)}¢`;
}
