// Numbers as the `.rb` export writes them.
//  - num: a fader, pan or rrand value, to 4 decimals (as before).
//  - pitchText: a pitch keeps every digit, so 53.123456789 comes back as it was.
//  - beatText: a time computed from steps and cursors keeps 12 significant digits, so float drift like
//    0.33333333333333337 is not written as a sleep.
export const num = (v: number) => String(Number(v.toFixed(4)));
export const pitchText = (v: number) => String(v);
export const beatText = (v: number) => String(Number(v.toPrecision(12)));
