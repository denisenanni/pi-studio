// Evaluates one pass of a code region into timed events (phase 1 of Code regions, TODO.md).
//
// Sonic Pi semantics that matter here:
// - The random draw counter keeps running across passes, like a live_loop: the state (`RunState`)
//   is carried from one pass to the next. `use_random_seed` sets the seed and restarts the counter.
// - `sleep` advances time in beats; `play`/`sample` happen at the current beat.
// - Playing from pass n means running passes 0..n-1 first (`passAt`), so the notes match playing
//   straight through.

import { parse, CodeError, type Block, type Node, type Pos } from "./parser";
import { RandomTableMissing, SpRandom } from "./random";
import { chordNotes, degreeChord, degreeNote, invert, noteFromName, scaleNotes, sharpMessage, spread, TheoryError, type Num } from "./theory";

export type Opts = Record<string, number | string | boolean>;
export type NoteEvent = { beat: number; kind: "note"; synth: string; note: number; opts: Opts; fx: string[] };
export type SampleEvent = { beat: number; kind: "sample"; name: string; opts: Opts; fx: string[] };
export type Event = NoteEvent | SampleEvent;

/** State carried from one pass to the next. `ticks` holds the last value of each tick key (core.rb:273-310).
 *  `spill` holds notes within TOLERANCE of the end of the last pass: they play at the start of the next
 *  one (Sonic Pi's live_loop runs a trailing sleep as the start of the next iteration), once. An overrun
 *  pass spills them too. */
export type RunState = { rand: SpRandom; synth: string; ticks: Map<string, number>; spill: Event[] };

export function newRunState(rand: SpRandom): RunState {
  return { rand, synth: "beep", ticks: new Map(), spill: [] };
}

export type PassError = { message: string; line: number; col: number };
/** `steps`: evaluation steps the pass took. `needsTable`: a draw found the random table not loaded. */
export type PassResult = { events: Event[]; beats: number; error: PassError | null; steps: number; needsTable: boolean };

export class Sym {
  constructor(readonly name: string) {}
}

/** A Ruby Integer. Floats are plain JavaScript numbers, so integer division (which floors) can be
 *  told apart from float division. */
export class RInt {
  constructor(readonly v: number) {}
}

/** Most iterations (times, each, map) one pass may run. Stops a runaway loop from freezing the app. */
export const MAX_ITERATIONS = 100_000;
/** Most evaluation steps (nodes) one pass may take, and most events it may produce. */
export const MAX_STEPS = 200_000;
export const MAX_EVENTS = 4_000;
/** Beats of slack for the overrun check and the pass end (floats from sums like 40 x 0.1). */
export const TOLERANCE = 1e-6;

class Rng {
  constructor(readonly from: number, readonly to: number, readonly excl: boolean) {}
  list(at: Pos): RInt[] {
    if (!Number.isInteger(this.from)) throw new EvalError("can't iterate from Float", at);
    const end = this.excl ? this.to - 1 : this.to;
    if (end - this.from + 1 > MAX_ITERATIONS) throw new EvalError(`range too large (limit ${MAX_ITERATIONS} values)`, at);
    const out: RInt[] = [];
    for (let i = this.from; i <= end; i++) out.push(new RInt(i));
    return out;
  }
}

/** A Ruby RingVector (core.rb:888). Indices wrap: the index is taken modulo the size (core.rb:889-893). */
export class Ring {
  constructor(readonly items: Value[]) {}
  at(i: number): Value {
    if (this.items.length === 0 || !Number.isFinite(i)) return null;
    const k = Math.floor(i);
    return this.items[((k % this.items.length) + this.items.length) % this.items.length];
  }
}

type Value = number | RInt | string | boolean | null | Sym | Value[] | Rng | Ring | { [key: string]: Value };

/** The number behind an Integer or a Float, or null for anything else. */
function numOf(v: Value | undefined): number | null {
  if (v instanceof RInt) return v.v;
  return typeof v === "number" ? v : null;
}

function wrap(n: number, asInt: boolean): Value {
  return asInt ? new RInt(n) : n;
}

class EvalError extends Error {
  constructor(message: string, readonly at: Pos) {
    super(message);
    this.name = "EvalError";
  }
}

function truthy(v: Value): boolean {
  return v !== null && v !== false;
}

function describe(v: Value): string {
  if (v === null) return "nil";
  if (Array.isArray(v)) return "Array";
  if (v instanceof Rng) return "Range";
  if (v instanceof Sym) return "Symbol";
  if (v instanceof RInt) return "Integer";
  if (v instanceof Ring) return "Ring";
  if (typeof v === "number") return "Float";
  if (typeof v === "string") return "String";
  if (typeof v === "boolean") return String(v);
  return "Object";
}

class Run {
  beat = 0;
  /** The last sleep call: where an overrun is reported. */
  lastSleep: Pos = { line: 1, col: 1 };
  readonly events: Event[] = [];
  private iterations = 0;
  steps = 0;
  private readonly fx: string[] = [];
  private readonly scopes: Map<string, Value>[] = [new Map()];

  constructor(readonly state: RunState) {}

  exec(body: Node[]): Value {
    let last: Value = null;
    for (const n of body) last = this.ev(n);
    return last;
  }

  /** Adds one event, refusing past the per-pass cap. */
  private addEvent(e: Event, at: Pos): void {
    if (this.events.length >= MAX_EVENTS) throw new EvalError(`too many notes in one pass (limit ${MAX_EVENTS})`, at);
    this.events.push(e);
  }

  /** Counts one iteration of a loop; the limit stops a runaway loop. */
  private iterate(at: Pos): void {
    if (++this.iterations > MAX_ITERATIONS) {
      throw new EvalError(`too many iterations in one pass (limit ${MAX_ITERATIONS})`, at);
    }
  }

  private lookup(name: string): { scope: Map<string, Value> } | null {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (this.scopes[i].has(name)) return { scope: this.scopes[i] };
    }
    return null;
  }

  ev(n: Node): Value {
    if (++this.steps > MAX_STEPS) throw new EvalError(`too many steps in one pass (limit ${MAX_STEPS})`, n);
    switch (n.k) {
      case "num": return n.int ? new RInt(n.v) : n.v;
      case "str": return n.v;
      case "sym": return new Sym(n.v);
      case "bool": return n.v;
      case "nil": return null;
      case "arr": return n.items.map((x) => this.ev(x));
      case "hash": {
        const h: { [key: string]: Value } = {};
        for (const [k, v] of n.pairs) h[k] = this.ev(v);
        return h;
      }
      case "range": {
        const from = numOf(this.ev(n.from)), to = numOf(this.ev(n.to));
        if (from === null || to === null) throw new EvalError("range bounds must be numbers", n);
        return new Rng(from, to, n.excl);
      }
      case "var": {
        const hit = this.lookup(n.name);
        if (!hit) throw new EvalError(`undefined local variable or method '${n.name}'`, n);
        return hit.scope.get(n.name) ?? null;
      }
      case "un": {
        const v = this.ev(n.e);
        if (n.op === "!") return !truthy(v);
        const x = numOf(v);
        if (x === null) throw new EvalError(`undefined method '-@' for ${describe(v)}`, n);
        return wrap(-x, v instanceof RInt);
      }
      case "logic": {
        const l = this.ev(n.l);
        if (n.op === "and") return truthy(l) ? this.ev(n.r) : l;
        return truthy(l) ? l : this.ev(n.r);
      }
      case "bin": return this.binary(n.op, this.ev(n.l), this.ev(n.r), n);
      case "index": {
        const recv = this.ev(n.recv), idx = this.ev(n.idx);
        const k = numOf(idx);
        if (recv instanceof Ring && k !== null) {
          if (!Number.isFinite(k)) throw new EvalError("index must be a finite number", n);   // Ruby: FloatDomainError
          return recv.at(k);
        }
        if (!Array.isArray(recv) || k === null) throw new EvalError(`undefined method '[]' for ${describe(recv)}`, n);
        const i = Math.trunc(k);
        const v = recv[i < 0 ? recv.length + i : i];   // Ruby: negative indices count from the end
        return v === undefined ? null : v;
      }
      case "assign": return this.assign(n);
      case "if": {
        if (truthy(this.ev(n.cond))) return this.exec(n.then);
        return n.els ? this.exec(n.els) : null;
      }
      case "call": return this.call(n);
      default: {
        const never: never = n;
        throw new Error(`unhandled node ${JSON.stringify(never)}`);
      }
    }
  }

  private binary(op: string, l: Value, r: Value, at: Pos): Value {
    if (op === "==") return equal(l, r);
    if (op === "!=") return !equal(l, r);
    const a = numOf(l), b = numOf(r);
    if (a === null || b === null) {
      throw new EvalError(`undefined method '${op}' for ${describe(l)}`, at);
    }
    const bothInt = l instanceof RInt && r instanceof RInt;
    switch (op) {
      case "+": return wrap(a + b, bothInt);
      case "-": return wrap(a - b, bothInt);
      case "*": return wrap(a * b, bothInt);
      case "/": {
        if (bothInt) {
          if (b === 0) throw new EvalError("divided by 0", at);
          return new RInt(Math.floor(a / b));   // Ruby: integer division floors
        }
        return a / b;
      }
      case "%": {
        if (b === 0) throw new EvalError("divided by 0", at);
        return wrap(((a % b) + b) % b, bothInt);   // Ruby: the result takes the sign of the divisor
      }
      case "<": return a < b;
      case ">": return a > b;
      case "<=": return a <= b;
      case ">=": return a >= b;
      default: throw new EvalError(`unknown operator ${op}`, at);
    }
  }

  private assign(n: Extract<Node, { k: "assign" }>): Value {
    let value = this.ev(n.value);
    if (n.op !== "=") {
      const hit = this.lookup(n.name);
      if (!hit) throw new EvalError(`undefined local variable or method '${n.name}'`, n);
      value = this.binary(n.op.slice(0, -1), hit.scope.get(n.name) ?? null, value, n);
    }
    const hit = this.lookup(n.name);
    (hit ? hit.scope : this.scopes[this.scopes.length - 1]).set(n.name, value);
    return value;
  }

  private args(nodes: Node[]): Value[] {
    return nodes.map((a) => this.ev(a));
  }

  private call(n: Extract<Node, { k: "call" }>): Value {
    if (n.recv === null) return this.builtin(n, this.args(n.args));
    const recv = this.ev(n.recv);
    return this.method(recv, n, this.args(n.args));
  }

  private builtin(n: Extract<Node, { k: "call" }>, args: Value[]): Value {
    const st = this.state;
    switch (n.name) {
      case "play": {
        const { notes, list, opts } = this.noteArgs(args, n);
        if (list) this.playChord(notes, opts, n);
        else if (notes[0] !== null) this.addNote(notes[0], opts, n);   // nil and :r are rests
        return null;
      }
      case "play_pattern_timed": {
        this.playPatternTimed(args, n);
        return null;
      }
      case "play_chord": {
        const notes = args[0];
        if (!(Array.isArray(notes) || notes instanceof Ring)) {
          throw new EvalError(`play_chord expects a list of notes such as [70, 75, 82], got ${describe(notes ?? null)}`, n);
        }
        this.playChord(this.noteList(notes instanceof Ring ? notes.items : notes, n), optsOf(args[1], n), n);
        return null;
      }
      case "sample": {
        const name = args[0];
        if (!(name instanceof Sym) && typeof name !== "string") throw new EvalError("sample expects a name", n);
        const opts = optsOf(args[1], n);
        this.addEvent({ beat: this.beat, kind: "sample", name: name instanceof Sym ? name.name : name, opts, fx: [...this.fx] }, n);
        return null;
      }
      case "sleep": {
        const b = numOf(args[0]);
        if (b === null || !Number.isFinite(b) || b < 0) throw new EvalError("sleep expects a number of beats, zero or more", n);
        this.beat += b;
        this.lastSleep = n;
        return null;
      }
      case "use_synth": {
        const name = args[0];
        if (!(name instanceof Sym)) throw new EvalError("use_synth expects a symbol, such as :prophet", n);
        st.synth = name.name;
        return null;
      }
      case "use_random_seed": {
        const seed = numOf(args[0]);
        if (seed === null || !Number.isInteger(seed) || seed < 0) {
          throw new EvalError("use_random_seed expects a whole number, zero or more", n);
        }
        st.rand.setSeed(seed, 0);   // restarts the draw counter, as Sonic Pi does
        return null;
      }
      case "with_fx": {
        const name = args[0];
        if (!(name instanceof Sym)) throw new EvalError("with_fx expects a symbol, such as :reverb", n);
        if (!n.block) throw new EvalError("with_fx needs a do ... end block", n);
        this.fx.push(name.name);
        try {
          this.callBlock(n.block, []);
        } finally {
          this.fx.pop();
        }
        return null;
      }
      case "scale": return this.theory(n, () => scale(args, n));
      case "chord": return this.theory(n, () => chord(args, n, (w) => this.charge(w, n)));
      case "chord_invert": return this.theory(n, () => {
        arity(args, 2, 2, "chord_invert(notes, shift)", n);
        return toRing(invert(numbers(args[0], n), number(args[1], n), (w) => this.charge(w, n)));
      });
      case "degree": return this.theory(n, () => {
        arity(args, 3, 3, "degree(degree, tonic, scale)", n);
        return fromNum(degreeNote(degreeArg(args[0], n), tonicOf(args[1], n), nameOf(args[2], n)));
      });
      case "chord_degree": return this.theory(n, () => chordDegree(args, n, (w) => this.charge(w, n)));
      case "spread": return this.theory(n, () => {
        const opts = args.length > 2 && isHash(args[args.length - 1]) ? args[args.length - 1] as { [k: string]: Value } : undefined;
        const rest = opts ? args.slice(0, -1) : args;
        arity(rest, 2, 2, "spread(num_accents, size, rotate: n)", n);
        const rotate = opts && opts.rotate !== undefined && numOf(opts.rotate) !== null ? numOf(opts.rotate)! : undefined;
        return new Ring(spread(number(rest[0], n), number(rest[1], n), rotate));
      });
      case "knit": {
        if (args.length % 2 !== 0) throw new EvalError("knit must have an even number of arguments", n);
        // Array * Float takes the whole part; a count below 1 adds nothing (knit's `if num_its > 0`).
        const counts = Array.from({ length: args.length / 2 }, (_, i) => Math.max(0, Math.trunc(number(args[2 * i + 1], n))));
        this.charge(counts.reduce((a, b) => a + b, 0), n);   // the whole result counts against the step budget
        const out: Value[] = [];
        counts.forEach((count, i) => { for (let k = 0; k < count; k++) out.push(args[2 * i]); });
        return new Ring(out);
      }
      case "one_in": {
        arity(args, 1, 1, "one_in(num)", n);
        const num = Math.trunc(number(args[0], n));   // num.to_i
        if (num < 1) return false;
        return st.rand.rrandI(1, num) === 1;   // lang/core.rb one_in: rrand_i(1, num) == 1
      }
      case "ring": return new Ring(args);   // lang/core.rb:2022-2023
      case "tick": return new RInt(this.tickValue(args, n));   // lang/core.rb:1362
      case "look": return new RInt(this.lookValue(args, n));   // lang/core.rb:1468
      case "rrand": return st.rand.rrand(number(args[0], n), number(args[1], n));
      case "rrand_i": return new RInt(st.rand.rrandI(number(args[0], n), number(args[1], n)));
      case "rand": return st.rand.rand(args.length ? number(args[0], n) : 1);
      case "choose": return this.chooseFrom(args[0], n);
      default:
        throw new EvalError(`undefined local variable or method '${n.name}'`, n);
    }
  }

  /** Runs a theory function; its refusal is reported at the call. */
  private theory(at: Pos, f: () => Value): Value {
    try {
      return f();
    } catch (e) {
      if (e instanceof TheoryError) throw new EvalError(e.message, at);
      throw e;
    }
  }

  /** `choose`: one draw, even from an empty list (core.rb:1037). An empty array gives nil (a rest); an empty
   *  ring (a chord or a scale) raises ZeroDivisionError in Sonic Pi, so it raises here too. */
  private chooseFrom(v: Value, at: Pos): Value {
    const ring = v instanceof Ring;
    const items = ring ? v.items : list(v, at);
    const i = this.state.rand.randI(items.length);
    if (items.length === 0) {
      if (ring) throw new EvalError("divided by 0", at);
      return null;
    }
    return items[i];
  }

  /** Counts the work a theory function does, in the units of steps: one limit for the whole pass. */
  private charge(work: number, at: Pos): void {
    this.steps += work;
    if (this.steps > MAX_STEPS) throw new EvalError(`too many steps in one pass (limit ${MAX_STEPS})`, at);
  }

  /** The tick key and its step and offset: `tick`, `tick :k`, `tick step: 2`, `tick :k, offset: 1`. */
  private counter(args: Value[], at: Pos): { key: string; step: number; offset: number } {
    let key = "default";
    let rest = args;
    if (args[0] instanceof Sym) { key = args[0].name; rest = args.slice(1); }
    if (rest.length > 1) throw new EvalError("tick takes a key and options, such as tick :x, step: 2", at);
    const opts = rest[0] === undefined ? {} : rest[0];
    if (!isHash(opts)) throw new EvalError("tick options must be key: value pairs, such as step: 2", at);
    const step = opts.step === undefined ? 1 : numOf(opts.step);
    const offset = opts.offset === undefined ? 0 : numOf(opts.offset);
    if (step === null || offset === null || !Number.isFinite(step) || !Number.isFinite(offset)) {
      throw new EvalError("tick step and offset must be finite numbers", at);
    }
    return { key, step, offset };
  }

  /** ThreadLocalCounter.tick (core.rb:273-295): the stored value moves by the step, starting from step - 1;
   *  the offset is added only to the value returned. */
  private tickValue(args: Value[], at: Pos): number {
    const { key, step, offset } = this.counter(args, at);
    const prev = this.state.ticks.get(key) ?? -1;
    this.state.ticks.set(key, prev + step);
    return prev + step + offset;
  }

  /** ThreadLocalCounter.look (core.rb:297-310): the stored value, 0 if never ticked; nothing moves. */
  private lookValue(args: Value[], at: Pos): number {
    const { key, offset } = this.counter(args, at);
    return (this.state.ticks.get(key) ?? 0) + offset;
  }

  private method(recv: Value, n: Extract<Node, { k: "call" }>, args: Value[]): Value {
    const name = n.name;
    // Array#ring and Range#ring (core.rb:1029, 1159) make a ring; tick and look on a list use it.
    // Only these names build the ring: any other method keeps its own error and never builds a huge range.
    if (name === "ring" || name === "tick" || name === "look") {
      if (recv instanceof Ring || Array.isArray(recv) || recv instanceof Rng) {
        const ring = recv instanceof Ring ? recv : new Ring(toList(recv as Value[] | Rng, n));
        if (name === "ring") return ring;
        if (name === "tick") return ring.at(this.tickValue(args, n));
        return ring.at(this.lookValue(args, n));
      }
    }
    if (recv instanceof Ring && (name === "each" || name === "map") && n.block) {
      if (name === "each") {
        for (const x of recv.items) {
          this.iterate(n);
          this.callBlock(n.block, [x]);
        }
        return recv;
      }
      return recv.items.map((x) => {
        this.iterate(n);
        return this.callBlock(n.block!, [x]);
      });
    }
    if (recv instanceof Ring) {
      if (name === "size" || name === "length") return recv.items.length;
      if (name === "to_a") return [...recv.items];
      if (name === "choose") return this.chooseFrom(recv, n);
    }
    const count = numOf(recv);
    if (count !== null && recv instanceof RInt && name === "times") {
      if (!n.block) throw new EvalError("times needs a do ... end block", n);
      for (let i = 0; i < count; i++) {
        this.iterate(n);
        this.callBlock(n.block, [new RInt(i)]);
      }
      return recv;
    }
    if (name === "choose" && (Array.isArray(recv) || recv instanceof Rng)) return this.chooseFrom(recv, n);
    if (name === "to_a" && recv instanceof Rng) return toList(recv, n);
    if (Array.isArray(recv)) {
      if (name === "size" || name === "length") return recv.length;
      if (name === "first") {
        if (args.length) return recv.slice(0, Math.max(0, number(args[0], n)));
        return recv.length ? recv[0] : null;
      }
      if (name === "last") {
        if (args.length) return recv.slice(Math.max(0, recv.length - Math.max(0, number(args[0], n))));
        return recv.length ? recv[recv.length - 1] : null;
      }
      if (name === "each" && n.block) {
        for (const x of recv) {
          this.iterate(n);
          this.callBlock(n.block, [x]);
        }
        return recv;
      }
      if (name === "map" && n.block) {
        return recv.map((x) => {
          this.iterate(n);
          return this.callBlock(n.block!, [x]);
        });
      }
    }
    if (recv instanceof Rng && name === "each" && n.block) {
      for (const x of recv.list(n)) {
        this.iterate(n);
        this.callBlock(n.block, [x]);
      }
      return recv;
    }
    throw new EvalError(`undefined method '${name}' for ${describe(recv)}`, n);
  }

  private callBlock(b: Block, values: Value[]): Value {
    const scope = new Map<string, Value>();
    b.params.forEach((p, i) => scope.set(p, values[i] ?? null));
    this.scopes.push(scope);
    try {
      return this.exec(b.body);
    } finally {
      this.scopes.pop();
    }
  }

  /** The notes of one `play`: a list (a chord, nil and :r inside it are rests) or one note. */
  private noteArgs(args: Value[], n: Pos): { notes: (number | null)[]; list: boolean; opts: Opts } {
    let opts: Opts = {};
    let rest = args;
    const last = args[args.length - 1];
    if (args.length > 1 && isHash(last)) {
      opts = optsOf(last, n);
      rest = args.slice(0, -1);
    }
    if (rest.length !== 1) throw new EvalError("play expects one note", n);
    const v = rest[0];
    if (Array.isArray(v) || v instanceof Ring) return { notes: this.noteList(v instanceof Ring ? v.items : v, n), list: true, opts };
    return { notes: [this.noteOf(v, n)], list: false, opts };
  }

  /** One note: a number or a name; nil and :r are a rest (null). */
  private noteOf(v: Value, at: Pos): number | null {
    if (v === null) return null;
    if (v instanceof Sym && (v.name === "r" || v.name === "rest")) return null;
    if (v instanceof Sym || typeof v === "string") return named(v instanceof Sym ? v.name : v, at);
    const midi = numOf(v);
    if (midi !== null) return midi;
    throw new EvalError(`play expects a note, got ${describe(v)}`, at);
  }

  private noteList(items: Value[], at: Pos): (number | null)[] {
    return items.map((x) => this.noteOf(x, at));
  }

  /** One note at the current beat. `pitch:` moves it and is not a synth param (sound.rb 4155); `duration:`
   *  becomes the sustain (calculate_sustain!, sound.rb 3708-3718) and is not passed on either. */
  private addNote(note: number, opts: Opts, at: Pos): void {
    const { pitch, duration, ...params } = opts;
    const shift = typeof pitch === "number" ? pitch : 0;
    // calculate_sustain! deletes :duration only when it computes a sustain; a given sustain keeps it.
    const env = duration === undefined ? params
      : params.sustain === undefined ? { ...params, sustain: sustainFor(duration, params, at) }
      : { ...params, duration };
    this.addEvent({ beat: this.beat, kind: "note", synth: this.state.synth, note: note + shift, opts: env, fx: [...this.fx] }, at);
  }

  /** play_pattern_timed (sound.rb 1278-1291): each note lasts its time from the ring of times, and the
   *  thread sleeps that long. The options apply to every note; a list in the pattern is a chord. */
  private playPatternTimed(args: Value[], at: Pos): void {
    const notes = args[0];
    if (!(Array.isArray(notes) || notes instanceof Ring)) {
      throw new EvalError(`play_pattern_timed expects a list of notes, got ${describe(notes ?? null)}`, at);
    }
    const times = args[1];
    const durations = Array.isArray(times) || times instanceof Ring
      ? (times instanceof Ring ? times.items : times).map((x) => number(x, at))
      : [number(times, at)];
    if (!durations.length) throw new EvalError("play_pattern_timed needs at least one time", at);
    const opts = args.length > 2 && isHash(args[args.length - 1]) ? optsOf(args[args.length - 1], at) : {};
    const items = notes instanceof Ring ? notes.items : notes;
    items.forEach((item, i) => {
      const d = durations[i % durations.length];
      if (!Number.isFinite(d) || d < 0) throw new EvalError("play_pattern_timed: a time must be a number, zero or more", at);
      const withTime: Opts = { ...opts, duration: d };
      if (Array.isArray(item) || item instanceof Ring) {
        this.playChord(this.noteList(item instanceof Ring ? item.items : item, at), withTime, at);
      } else {
        const midi = this.noteOf(item, at);
        if (midi !== null) this.addNote(midi, withTime, at);
      }
      this.beat += d;
      this.lastSleep = at;
    });
  }

  /** A list played at once. The amp is split between the notes, rests included (sound.rb trigger_chord
   *  3577-3579); each rest is skipped. An empty list plays nothing. */
  private playChord(notes: (number | null)[], opts: Opts, at: Pos): void {
    const amp = typeof opts.amp === "number" ? opts.amp : 1;
    for (const note of notes) {
      if (note !== null) this.addNote(note, { ...opts, amp: amp / notes.length }, at);
    }
  }
}

// ── theory functions' arguments (lang/western_theory.rb) ─────────────────────

const fromNum = (n: Num): Value => wrap(n.v, n.int);
const toRing = (notes: Num[]) => new Ring(notes.map(fromNum));

function arity(args: Value[], min: number, max: number, usage: string, at: Pos): void {
  if (args.length < min || args.length > max) throw new EvalError(`expected ${usage}`, at);
}

/** note.rb resolve_midi_note_without_octave: a number stays itself, a name becomes its MIDI number. */
function tonicOf(v: Value, at: Pos): Num {
  if (v instanceof RInt) return { v: v.v, int: true };
  if (typeof v === "number") return { v, int: false };
  if (v instanceof Sym || typeof v === "string") return { v: named(v instanceof Sym ? v.name : v, at), int: true };
  throw new EvalError(`expected a note, got ${describe(v)}`, at);
}

function nameOf(v: Value, at: Pos): string {
  if (v instanceof Sym) return v.name;
  if (typeof v === "string") return v;
  throw new EvalError(`expected a name such as :major, got ${describe(v)}`, at);
}

function degreeArg(v: Value, at: Pos): number | string {
  const x = numOf(v);
  return x !== null ? x : nameOf(v, at);
}

function numbers(v: Value, at: Pos): Num[] {
  const items = v instanceof Ring ? v.items : Array.isArray(v) ? v : null;
  if (!items) throw new EvalError(`expected a list of notes, got ${describe(v)}`, at);
  return items.map((x) => {
    if (numOf(x) === null) throw new EvalError(`expected a list of numbers, got ${describe(x)} in it`, at);
    return { v: numOf(x)!, int: x instanceof RInt };
  });
}

/** `scale(name)` or `scale(tonic, name)`, with num_octaves:. */
function scale(args: Value[], at: Pos): Value {
  arity(args, 1, 3, "scale(tonic, name)", at);
  const [first, second, third] = args;
  const named_ = second !== undefined && !isHash(second);
  const opts = named_ ? third : second;
  if ((!named_ && third !== undefined) || (opts !== undefined && !isHash(opts))) throw new EvalError("expected scale(tonic, name, num_octaves: n)", at);
  const n = opts && isHash(opts) ? opts.num_octaves : undefined;
  const count = n === undefined || n === null || n === false ? 1 : number(n, at);
  return toRing(named_
    ? scaleNotes(tonicOf(first, at), nameOf(second, at), count)
    : scaleNotes({ v: 0, int: true }, nameOf(first, at), count));
}

/** `chord(name)` or `chord(tonic, name)`, with invert: and num_octaves:. A nil tonic gives []. */
function chord(args: Value[], at: Pos, charge: (work: number) => void): Value {
  arity(args, 1, 3, "chord(tonic, name)", at);
  const [first, ...rest] = args;
  const bare = rest.length === 0 || (rest.length === 1 && isHash(rest[0]));
  const tonic = bare ? new RInt(0) : first;
  const name = bare ? first : rest[0];
  const opts = bare ? rest[0] : rest[1];
  if (opts !== undefined && !isHash(opts)) throw new EvalError("expected chord(tonic, name, invert: n, num_octaves: n)", at);
  if (tonic === null) return [];
  const o = opts && isHash(opts) ? opts : {};
  // nil and false count as the default, as in Sonic Pi.
  const unset = (x: Value | undefined) => x === undefined || x === null || x === false;
  const count = unset(o.num_octaves) ? 1 : number(o.num_octaves, at);
  const notes = chordNotes(tonicOf(tonic, at), nameOf(name, at), count);
  // Any invert: given (0 too) goes through chord_invert, which sorts.
  return toRing(unset(o.invert) ? notes : invert(notes, number(o.invert, at), charge));
}

/** `chord_degree(degree, tonic, scale = :major, notes = 4, invert: 0)`: options only after all four. */
function chordDegree(args: Value[], at: Pos, charge: (work: number) => void): Value {
  arity(args, 2, 5, "chord_degree(degree, tonic, scale, notes, invert: n)", at);
  const [degree, tonic, scaleName = new Sym("major"), count = new RInt(4), opts] = args;
  if (opts !== undefined && !isHash(opts)) throw new EvalError("expected chord_degree(degree, tonic, scale, notes, invert: n)", at);
  const notes = degreeChord(degreeArg(degree, at), tonicOf(tonic, at), nameOf(scaleName, at), number(count, at));
  const shift = opts && isHash(opts) && opts.invert !== undefined ? number(opts.invert, at) : 0;
  return toRing(invert(notes, shift, charge));
}

/** calculate_sustain! (sound.rb 3708-3718): the duration less the attack, decay and release given (absent
 *  ones count 0), never below 0. Sonic Pi subtracts release here, not sustain. */
function sustainFor(duration: Opts[string], p: Opts, at: Pos): number {
  if (typeof duration !== "number" || !Number.isFinite(duration)) throw new EvalError("duration must be a number", at);
  const given = (k: string) => {
    const v = p[k];
    if (v === undefined) return 0;
    if (typeof v !== "number") throw new EvalError(`${k} must be a number`, at);   // Sonic Pi's arithmetic fails on it
    return v;
  };
  return Math.max(0, duration - (given("attack") + given("decay") + given("release")));
}

/** A note name's MIDI number, or an error that says what to write. */
function named(name: string, at: Pos): number {
  const sharp = /^([a-gA-G])#(-?[0-9]*)$/.exec(name)   // only a plain letter: `cs#` is not a note to correct;
  if (sharp) throw new EvalError(sharpMessage(sharp[1], sharp[2]), at);
  const midi = noteFromName(name);
  if (midi === null) throw new EvalError(`unknown note :${name}`, at);
  return midi;
}

function isHash(v: Value): v is { [key: string]: Value } {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Sym) && !(v instanceof Rng) && !(v instanceof RInt) && !(v instanceof Ring);
}

function optsOf(v: Value | undefined, at: Pos): Opts {
  if (v === undefined) return {};
  if (!isHash(v)) throw new EvalError(`expected options such as amp: 0.5, got ${describe(v)}`, at);
  const out: Opts = {};
  for (const [k, x] of Object.entries(v)) {
    const num = numOf(x);
    if (x instanceof Sym) out[k] = x.name;
    else if (num !== null) out[k] = num;
    else if (typeof x === "string" || typeof x === "boolean") out[k] = x;
    else throw new EvalError(`option ${k} must be a number, string or boolean`, at);
  }
  return out;
}

function number(v: Value | undefined, at: Pos): number {
  const x = numOf(v ?? null);
  if (x === null) throw new EvalError(`expected a number, got ${describe(v ?? null)}`, at);
  return x;
}

function list(v: Value | undefined, at: Pos): Value[] {
  if (Array.isArray(v)) return v;
  if (v instanceof Ring) return v.items;   // chord(...) and scale(...) give rings
  if (v instanceof Rng) return toList(v, at);
  throw new EvalError(`choose expects a list or range, got ${describe(v ?? null)}`, at);
}

function toList(v: Value[] | Rng, at: Pos): Value[] {
  return Array.isArray(v) ? v : v.list(at);
}

function equal(a: Value, b: Value): boolean {
  if (a instanceof Sym && b instanceof Sym) return a.name === b.name;
  const x = numOf(a), y = numOf(b);
  if (x !== null && y !== null) return x === y;
  return a === b;
}

// ── public API ──────────────────────────────────────────────────────────────────────────────────

/** Parse a region's code. Throws CodeError with the position of the problem. */
export function compile(code: string): Node[] {
  return parse(code);
}

/** The value of the code's last expression, as plain data (tests compare it with Sonic Pi's). */
export function evaluate(code: string): unknown {
  const plain = (v: Value): unknown => {
    if (v instanceof RInt) return v.v;
    if (v instanceof Ring) return v.items.map(plain);
    if (Array.isArray(v)) return v.map(plain);
    return v;
  };
  return plain(new Run(newRunState(new SpRandom(null, 0))).exec(compile(code)));
}

/** Run one pass of `passBeats` beats (Infinity: no fixed length). Random draws, ticks and `use_synth`
 *  persist in `state` for the next pass, also after an error. Evaluation always runs to the end of the
 *  pass, so an overrun reports the full length and the draws stay in order. Events inside the pass play;
 *  events past its end are dropped; an event exactly at the end moves to the next pass (`state.spill`),
 *  so it plays once. A runtime error silences the pass's own events, but notes carried in from the
 *  previous pass still play. */
export function runPass(program: Node[], state: RunState, passBeats = Infinity): PassResult {
  const run = new Run(state);
  const carried = state.spill;
  state.spill = [];
  let error: PassError | null = null;
  try {
    run.exec(program);
    if (run.beat > passBeats + TOLERANCE) {
      const at = run.lastSleep;
      error = { message: `code lasts ${num(run.beat)} beats, pass is ${num(passBeats)} beats`, line: at.line, col: at.col };
    }
  } catch (e) {
    if (e instanceof RandomTableMissing) {
      return { events: carried, beats: run.beat, error: { message: e.message, line: 1, col: 1 }, steps: run.steps, needsTable: true };
    }
    const err = passError(e);
    if (!err) throw e;
    return { events: carried, beats: run.beat, error: err, steps: run.steps, needsTable: false };
  }
  // Carried notes join after evaluation, so they don't count against this pass's note cap.
  const own: Event[] = [];
  for (const e of [...carried, ...run.events]) {
    if (e.beat > passBeats + TOLERANCE) continue;   // past the end of the pass: dropped
    if (e.beat >= passBeats - TOLERANCE) state.spill.push({ ...e, beat: Math.max(0, e.beat - passBeats) });
    else own.push(e);
  }
  return { events: own, beats: run.beat, error, steps: run.steps, needsTable: false };
}

function passError(e: unknown): PassError | null {
  if (e instanceof EvalError) return { message: e.message, line: e.at.line, col: e.at.col };
  if (e instanceof CodeError) return { message: e.message, line: e.line, col: e.col };
  return null;
}

/** Shortest form of a beat count for a message: 5 and 2.5, not 5.000000001. */
const num = (x: number) => String(Number(x.toFixed(4)));

/** Run passes 0..count-1 and return them, sharing one state (so the draws carry over). */
export function runPasses(program: Node[], state: RunState, count: number, passBeats = Infinity): PassResult[] {
  const out: PassResult[] = [];
  for (let i = 0; i < count; i++) out.push(runPass(program, state, passBeats));
  return out;
}

/** Pass `index` for a fresh region: passes 0..index-1 are run first, as playing from there does. */
export function passAt(program: Node[], state: RunState, index: number, passBeats = Infinity): PassResult {
  runPasses(program, state, index, passBeats);
  return runPass(program, state, passBeats);
}

/** A warning when a pass does not fill the region (its sleeps must add up to the region length). */
export function passLengthWarning(beats: number, regionBeats: number): string | null {
  if (Math.abs(beats - regionBeats) < 1e-9) return null;
  return `pass lasts ${beats} beats but the region is ${regionBeats} beats`;
}
