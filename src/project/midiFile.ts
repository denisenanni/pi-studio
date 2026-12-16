// Standard MIDI Files (.mid) — export the arrangement for other DAWs, import parts from them.
//
// Export: SMF type 1, 480 PPQ. Track 0 holds name, tempo and time signature; then one MIDI track
// per PiStudio track. Synth tracks get their own channel; drum-like sample tracks go to channel 10
// with General MIDI drum notes; other samples (loops, ambient…) play note C4 on their own channel.
// Import: melodic parts → Rhodey synth tracks; channel 10 → one sample track per drum sound.

import { expand } from "./takes";
import { emptyPattern, newId, TRACK_COLORS, type Pattern, type Project, type Region, type Track } from "./types";

const PPQ = 480;
const DRUM_CH = 9;

// ── General MIDI drums ↔ Sonic Pi samples ───────────────────────────────────

/** GM drum note → Sonic Pi sample (import). */
const GM_TO_SAMPLE: Record<number, string> = {
  35: "bd_haus", 36: "bd_haus", 37: "drum_snare_soft", 38: "sn_dolf", 39: "perc_snap", 40: "sn_dolf",
  41: "drum_tom_lo_hard", 43: "drum_tom_lo_hard", 45: "drum_tom_mid_hard", 47: "drum_tom_mid_hard",
  48: "drum_tom_hi_hard", 50: "drum_tom_hi_hard",
  42: "drum_cymbal_closed", 44: "drum_cymbal_pedal", 46: "drum_cymbal_open",
  49: "drum_splash_hard", 57: "drum_splash_hard", 51: "drum_cymbal_soft", 59: "drum_cymbal_soft",
  52: "drum_cymbal_hard", 55: "drum_splash_soft", 56: "drum_cowbell", 81: "elec_triangle",
};
const GM_FALLBACK_SAMPLE = "perc_snap";

/** Sonic Pi sample → GM drum note (export); null = not a drum, play it melodically. */
export function gmNoteForSample(name: string): number | null {
  const rules: [RegExp, number][] = [
    [/^bd_|kick|drum_bass/, 36], [/cymbal_closed|hat/, 42], [/cymbal_pedal/, 44], [/cymbal_open/, 46],
    [/^sn_|snare/, 38], [/splash|crash/, 49], [/cymbal/, 51], [/tom_lo/, 41], [/tom_mid/, 45], [/tom/, 48],
    [/cowbell/, 56], [/snap|clap/, 39], [/triangle/, 81], [/^perc_|^elec_(tick|blip|ping|wood|pop)/, 37],
  ];
  for (const [re, n] of rules) if (re.test(name)) return n;
  return null;
}

// ── Writing ─────────────────────────────────────────────────────────────────

function vlq(n: number): number[] {
  let v = Math.max(0, Math.round(n));
  const out = [v & 0x7f];
  while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
  return out;
}
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const text = (s: string) => Array.from(new TextEncoder().encode(s));
const meta = (type: number, data: number[]) => [0xff, type, ...vlq(data.length), ...data];

type TimedEvent = { tick: number; order: number; data: number[] }; // order: note-offs before note-ons

function chunk(id: string, body: number[]): number[] {
  return [...text(id), ...u32(body.length), ...body];
}

function trackChunk(events: TimedEvent[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let last = 0;
  for (const e of events) {
    body.push(...vlq(e.tick - last), ...e.data);
    last = e.tick;
  }
  body.push(0, 0xff, 0x2f, 0); // end of track
  return chunk("MTrk", body);
}

export function exportMidi(project: Project): Uint8Array {
  const [beats, denom] = project.timeSignature;
  const ticksPerBar = PPQ * beats; // PiStudio beats are quarter notes
  const tempo = Math.round(60_000_000 / project.bpm);
  const conductor: TimedEvent[] = [
    { tick: 0, order: 0, data: meta(0x03, text(project.name)) },
    { tick: 0, order: 0, data: meta(0x51, [(tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255]) },
    { tick: 0, order: 0, data: meta(0x58, [beats, Math.round(Math.log2(denom)), 24, 8]) },
  ];

  const chunks: number[][] = [trackChunk(conductor)];
  let nextCh = 0;
  const allocChannel = (): number => {
    const ch = nextCh;
    nextCh = (nextCh + 1) % 16;
    if (nextCh === DRUM_CH) nextCh++;
    return ch === DRUM_CH ? allocChannel() : ch;
  };

  for (const t of project.tracks) {
    const drumNote = t.kind === "sample" ? gmNoteForSample(t.sample) : null;
    const ch = drumNote !== null ? DRUM_CH : allocChannel();
    const events: TimedEvent[] = [{ tick: 0, order: 0, data: meta(0x03, text(t.name)) }];
    for (const r of project.regions.filter((x) => x.trackId === t.id)) {
      for (const e of expand(r)) {
        const on = Math.round(e.at * ticksPerBar);
        const note = e.kind === "note" ? Math.round(e.note) : drumNote ?? 60;
        const vel = e.kind === "note" ? e.velocity : (e.params.amp ?? 1);
        const len = e.kind === "note" ? Math.max(1, Math.round(e.dur * ticksPerBar)) : PPQ / 8;
        if (note < 0 || note > 127) continue;
        events.push({ tick: on, order: 1, data: [0x90 | ch, note, Math.max(1, Math.min(127, Math.round(vel * 127)))] });
        events.push({ tick: on + len, order: 0, data: [0x80 | ch, note, 0] });
      }
    }
    chunks.push(trackChunk(events));
  }

  const header = chunk("MThd", [...u16(1), ...u16(chunks.length), ...u16(PPQ)]);
  return new Uint8Array([...header, ...chunks.flat()]);
}

// ── Reading ─────────────────────────────────────────────────────────────────

type RawNote = { track: number; ch: number; note: number; vel: number; on: number; off: number };

function parseSmf(bytes: Uint8Array) {
  let pos = 0;
  const need = (n: number) => { if (pos + n > bytes.length) throw new Error("The MIDI file is cut short."); };
  const read32 = () => { need(4); const v = (bytes[pos] << 24 | bytes[pos + 1] << 16 | bytes[pos + 2] << 8 | bytes[pos + 3]) >>> 0; pos += 4; return v; };
  const read16 = () => { need(2); const v = bytes[pos] << 8 | bytes[pos + 1]; pos += 2; return v; };
  const id = () => { need(4); const s = String.fromCharCode(...bytes.slice(pos, pos + 4)); pos += 4; return s; };

  if (id() !== "MThd") throw new Error("This isn't a MIDI file.");
  const hlen = read32();
  const format = read16(), ntrks = read16(), division = read16();
  pos += hlen - 6;
  if (division & 0x8000) throw new Error("SMPTE-timed MIDI files aren't supported.");
  if (format > 2) throw new Error("Unknown MIDI file format.");

  let tempo: number | null = null;
  let timeSig: [number, number] | null = null;
  const names: string[] = [];
  const notes: RawNote[] = [];

  for (let t = 0; t < ntrks && pos < bytes.length; t++) {
    const cid = id();
    const len = read32();
    const end = pos + len;
    if (cid !== "MTrk") { pos = end; continue; }
    let tick = 0;
    let status = 0;
    const open = new Map<string, { vel: number; on: number }[]>();
    const vlqRead = () => { let v = 0, b; do { need(1); b = bytes[pos++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };

    while (pos < end) {
      tick += vlqRead();
      need(1);
      let b = bytes[pos];
      if (b & 0x80) { status = b; pos++; } else if (!status) throw new Error("Malformed MIDI track.");
      b = status;
      if (b === 0xff) {
        const type = bytes[pos++];
        const l = vlqRead();
        const data = bytes.slice(pos, pos + l);
        pos += l;
        if (type === 0x03 && !names[t]) names[t] = new TextDecoder().decode(data).trim();
        if (type === 0x51 && tempo === null && l === 3) tempo = 60_000_000 / (data[0] << 16 | data[1] << 8 | data[2]);
        if (type === 0x58 && timeSig === null && l >= 2) timeSig = [data[0], 2 ** data[1]];
        status = 0; // meta/sysex cancel running status
        continue;
      }
      if (b === 0xf0 || b === 0xf7) { const l = vlqRead(); pos += l; status = 0; continue; }
      const kind = b & 0xf0, ch = b & 0x0f;
      const d1 = bytes[pos++];
      const d2 = kind === 0xc0 || kind === 0xd0 ? 0 : bytes[pos++];
      const key = `${ch}:${d1}`;
      if (kind === 0x90 && d2 > 0) {
        const list = open.get(key) ?? [];
        list.push({ vel: d2, on: tick });
        open.set(key, list);
      } else if (kind === 0x80 || kind === 0x90) {
        const o = open.get(key)?.shift();
        if (o) notes.push({ track: t, ch, note: d1, vel: o.vel, on: o.on, off: Math.max(tick, o.on + 1) });
      }
    }
    // Notes never released: give them a beat.
    for (const [key, list] of open) {
      const [ch, note] = key.split(":").map(Number);
      for (const o of list) notes.push({ track: t, ch, note, vel: o.vel, on: o.on, off: o.on + division });
    }
    pos = end;
  }
  return { ppq: division, tempo, timeSig, names, notes };
}

export type MidiImport = { tracks: Track[]; regions: Region[]; bpm: number | null; timeSignature: [number, number] | null; noteCount: number };

/** Turn a .mid file into PiStudio tracks + regions (positions in the target project's bars). */
export function importMidi(bytes: Uint8Array, project: Project, fileName: string): MidiImport {
  const smf = parseSmf(bytes);
  if (!smf.notes.length) throw new Error("This MIDI file has no notes.");
  const empty = project.regions.length === 0;
  const beatsPerBar = empty && smf.timeSig ? smf.timeSig[0] : project.timeSignature[0];
  const toBar = (tick: number) => tick / smf.ppq / beatsPerBar;

  // Group: melodic parts by (track, channel); drums by GM sound.
  const groups = new Map<string, { name: string; kind: "synth" | "sample"; sample?: string; notes: RawNote[]; track?: number }>();
  const multiCh = new Set<number>();
  const chans = new Map<number, Set<number>>();
  for (const n of smf.notes) { const s = chans.get(n.track) ?? new Set(); s.add(n.ch); chans.set(n.track, s); }
  for (const [t, s] of chans) if ([...s].filter((c) => c !== DRUM_CH).length > 1) multiCh.add(t);
  const base = fileName.replace(/\.[^.]+$/, "");

  for (const n of smf.notes) {
    if (n.ch === DRUM_CH) {
      // One sample track per drum sound (per MIDI track); keep the MIDI track's name when it
      // holds a single sound (e.g. "Kick"), otherwise name it after the sample.
      const sample = GM_TO_SAMPLE[n.note] ?? GM_FALLBACK_SAMPLE;
      const k = `d:${n.track}:${sample}`;
      const g = groups.get(k) ?? { name: sample, kind: "sample" as const, sample, notes: [], track: n.track };
      g.notes.push(n);
      groups.set(k, g);
    } else {
      const k = `m:${n.track}:${n.ch}`;
      const label = smf.names[n.track] || `${base} ${n.track + 1}`;
      const g = groups.get(k) ?? { name: multiCh.has(n.track) ? `${label} ch${n.ch + 1}` : label, kind: "synth" as const, notes: [] };
      g.notes.push(n);
      groups.set(k, g);
    }
  }

  // Drum tracks that carry a single sound inherit the MIDI track name.
  const drumSounds = new Map<number, number>();
  for (const g of groups.values()) if (g.kind === "sample" && g.track !== undefined) drumSounds.set(g.track, (drumSounds.get(g.track) ?? 0) + 1);
  for (const g of groups.values()) {
    if (g.kind === "sample" && g.track !== undefined && drumSounds.get(g.track) === 1 && smf.names[g.track]) g.name = smf.names[g.track];
  }

  const tracks: Track[] = [];
  const regions: Region[] = [];
  let i = project.tracks.length;
  for (const g of groups.values()) {
    const track: Track = {
      id: newId("trk"), name: g.name, color: TRACK_COLORS[i++ % TRACK_COLORS.length],
      kind: g.kind, synth: "rhodey", sample: g.sample ?? "bd_haus",
      fxChain: [], volumeDb: -6, pan: 0, mute: false, solo: false, params: {}, rrandParams: {},
    };
    const startBar = Math.floor(Math.min(...g.notes.map((n) => toBar(n.on))));
    const endBar = Math.max(startBar + 1, Math.ceil(Math.max(...g.notes.map((n) => toBar(n.off))) - 1e-6));
    // 1/16 grid if everything lands on it, otherwise the finest (1/64).
    const on16 = (b: number) => Math.abs(b * 16 - Math.round(b * 16)) < 0.02;
    const spb = g.notes.every((n) => on16(toBar(n.on) - startBar) && (g.kind === "sample" || on16(toBar(n.off) - toBar(n.on)))) ? 16 : 64;
    const bars = endBar - startBar;
    const pattern: Pattern = emptyPattern(bars, spb);
    for (const n of g.notes) {
      const step = Math.round((toBar(n.on) - startBar) * spb);
      if (step < 0 || step >= pattern.steps) continue;
      if (g.kind === "synth") {
        pattern.notes.push({
          id: newId("n"), step, note: n.note,
          duration: Math.max(1, Math.min(pattern.steps - step, Math.round((toBar(n.off) - toBar(n.on)) * spb))),
          velocity: Math.round((n.vel / 127) * 100) / 100, params: {}, rrandParams: {},
        });
      } else {
        const amp = Math.round((n.vel / 127) * 100) / 100;
        if (pattern.activeSteps[step] && (pattern.stepParams[step]?.amp ?? 1) >= amp) continue;
        pattern.activeSteps[step] = true;
        pattern.stepParams[step] = { amp };
      }
    }
    pattern.notes.sort((a, b) => a.step - b.step || a.note - b.note);
    tracks.push(track);
    regions.push({ id: newId("rgn"), trackId: track.id, name: g.name, startBar, lengthBars: bars, pattern });
  }

  return {
    tracks,
    regions,
    bpm: empty && smf.tempo ? Math.round(smf.tempo * 100) / 100 : null,
    timeSignature: empty && smf.timeSig ? smf.timeSig : null,
    noteCount: smf.notes.length,
  };
}
