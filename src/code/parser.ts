// Parser for the Sonic Pi subset used in code regions (see TODO.md, Code regions). It reads Ruby
// syntax for the constructs in the subset and reports errors with a line and column.
// Not a general Ruby parser: anything outside the subset is a syntax error, with the position.

import { sharpMessage } from "./theory";

export class CodeError extends Error {
  constructor(message: string, readonly line: number, readonly col: number) {
    super(`${line}:${col}: ${message}`);
    this.name = "CodeError";
  }
}

export type Tok = {
  t: "num" | "str" | "sym" | "id" | "label" | "kw" | "op" | "nl" | "eof";
  v: string;
  num: number;
  line: number;
  col: number;
  sp: boolean;   // whitespace before this token
};

const KEYWORDS = new Set(["do", "end", "if", "elsif", "else", "unless", "then", "true", "false", "nil", "and", "or", "not"]);
const OPS3 = ["..."];
const OPS2 = ["..", "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", "*=", "/="];
const OPS1 = "+-*/%<>=!()[]{},.|;";

export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0, line = 1, lineStart = 0, sp = true;
  const push = (t: Tok["t"], v: string, start: number, num = 0) => {
    out.push({ t, v, num, line, col: start - lineStart + 1, sp });
    sp = false;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") {
      push("nl", "\n", i);
      i++; line++; lineStart = i; sp = true;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { i++; sp = true; continue; }
    if (c === "#") { while (i < src.length && src[i] !== "\n") i++; sp = true; continue; }
    const start = i;
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9_]/.test(src[j])) j++;
      if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
        j++;
        while (j < src.length && /[0-9_]/.test(src[j])) j++;
      }
      const text = src.slice(i, j).replace(/_/g, "");
      push("num", text, start, Number(text));
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\n") throw new CodeError("unterminated string", line, start - lineStart + 1);
        j++;
      }
      if (j >= src.length) throw new CodeError("unterminated string", line, start - lineStart + 1);
      push("str", src.slice(i + 1, j), start);
      i = j + 1;
      continue;
    }
    if (c === ":" && /[A-Za-z_]/.test(src[i + 1] ?? "")) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_?!]/.test(src[j])) j++;
      // `:c#4` is `:c` and a comment to Ruby: a silent wrong note, so say it. `:cs#4` too, but `:as#old` is
      // A# with a comment, as Ruby reads it (a two-letter name needs the octave digit after the #).
      const name = src.slice(i + 1, j);
      const octaveAfter = /^-?[0-9]/.test(src.slice(j + 1));
      if (src[j] === "#" && (/^[a-gA-G]$/.test(name) || (/^[a-gA-G][sSbB]$/.test(name) && octaveAfter))) {
        const octave = /^-?[0-9]*/.exec(src.slice(j + 1))![0];
        throw new CodeError(sharpMessage(src.slice(i + 1, j), octave), line, start - lineStart + 1);
      }
      push("sym", src.slice(i + 1, j), start);
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_?!]/.test(src[j])) j++;
      // A trailing ? or ! belongs to the name, except in `x!=y`, where it is part of `!=`.
      if (j > i + 1 && (src[j - 1] === "?" || src[j - 1] === "!") && src[j] === "=") j--;
      const word = src.slice(i, j);
      // `key: value` in an argument list: an identifier right before a colon and a space.
      if (src[j] === ":" && src[j + 1] !== ":" && (src[j + 1] === " " || src[j + 1] === "\t")) {
        push("label", word, start);
        i = j + 1;
        continue;
      }
      if (KEYWORDS.has(word)) push("kw", word, start);
      else push("id", word, start);
      i = j;
      continue;
    }
    const three = src.slice(i, i + 3), two = src.slice(i, i + 2);
    if (OPS3.includes(three)) { push("op", three, start); i += 3; continue; }
    if (OPS2.includes(two)) { push("op", two, start); i += 2; continue; }
    if (OPS1.includes(c)) { push("op", c, start); i++; continue; }
    throw new CodeError(`unexpected character '${c}'`, line, start - lineStart + 1);
  }
  out.push({ t: "eof", v: "", num: 0, line, col: i - lineStart + 1, sp: true });
  return out;
}

// ── AST ─────────────────────────────────────────────────────────────────────────────────────────

export type Pos = { line: number; col: number };
export type Node = Pos & (
  | { k: "num"; v: number; int: boolean }
  | { k: "str"; v: string }
  | { k: "sym"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "nil" }
  | { k: "arr"; items: Node[] }
  | { k: "hash"; pairs: [string, Node][] }
  | { k: "range"; from: Node; to: Node; excl: boolean }
  | { k: "var"; name: string }
  | { k: "call"; recv: Node | null; name: string; args: Node[]; block: Block | null }
  | { k: "assign"; name: string; op: string; value: Node }
  | { k: "bin"; op: string; l: Node; r: Node }
  | { k: "un"; op: string; e: Node }
  | { k: "logic"; op: "and" | "or"; l: Node; r: Node }
  | { k: "index"; recv: Node; idx: Node }
  | { k: "if"; cond: Node; then: Node[]; els: Node[] | null }
);
export type Block = { params: string[]; body: Node[] } & Pos;

// ── parser ──────────────────────────────────────────────────────────────────────────────────────

const CMP = new Set(["==", "!=", "<", ">", "<=", ">="]);
const ASSIGN = new Set(["=", "+=", "-=", "*=", "/="]);

export function parse(src: string): Node[] {
  return new Parser(lex(src)).program();
}

class Parser {
  private i = 0;
  private locals: Set<string>[] = [new Set()];

  constructor(private readonly toks: Tok[]) {}

  private get cur(): Tok { return this.toks[this.i]; }
  private peek(n = 1): Tok { return this.toks[Math.min(this.i + n, this.toks.length - 1)]; }
  private next(): Tok { return this.toks[this.i++]; }
  private is(t: Tok["t"], v?: string): boolean {
    return this.cur.t === t && (v === undefined || this.cur.v === v);
  }
  private isOp(v: string): boolean { return this.is("op", v); }
  private isKw(v: string): boolean { return this.is("kw", v); }
  private fail(msg: string, tok: Tok = this.cur): never {
    throw new CodeError(msg, tok.line, tok.col);
  }
  private expectOp(v: string): Tok {
    if (!this.isOp(v)) this.fail(`expected '${v}' but found ${this.describe(this.cur)}`);
    return this.next();
  }
  private expectKw(v: string): Tok {
    if (!this.isKw(v)) this.fail(`expected '${v}' but found ${this.describe(this.cur)}`);
    return this.next();
  }
  private describe(t: Tok): string {
    if (t.t === "eof") return "end of code";
    if (t.t === "nl") return "end of line";
    return `'${t.t === "str" ? `"${t.v}"` : t.v}'`;
  }
  private skipNl(): void {
    while (this.is("nl") || this.isOp(";")) this.next();
  }
  private pos(t: Tok = this.cur): Pos { return { line: t.line, col: t.col }; }

  program(): Node[] {
    const body = this.statements(() => this.is("eof"));
    if (!this.is("eof")) this.fail(`unexpected ${this.describe(this.cur)}`);
    return body;
  }

  /** Statements up to a terminator (a keyword such as end/else, a closing brace, or the end). */
  private statements(stop: () => boolean): Node[] {
    const out: Node[] = [];
    this.skipNl();
    while (!stop()) {
      out.push(this.statement());
      if (!(this.is("nl") || this.isOp(";") || stop())) {
        this.fail(`unexpected ${this.describe(this.cur)}`);
      }
      this.skipNl();
    }
    return out;
  }

  private statement(): Node {
    const start = this.cur;
    if (this.isKw("if") || this.isKw("unless")) return this.ifStatement();
    let e = this.expr();
    // Modifier form: `play 60 if x`
    if (this.isKw("if") || this.isKw("unless")) {
      const neg = this.next().v === "unless";
      const cond = this.expr();
      e = { ...this.pos(start), k: "if", cond: neg ? { ...this.pos(start), k: "un", op: "!", e: cond } : cond, then: [e], els: null };
    }
    return e;
  }

  private ifStatement(): Node {
    const head = this.next();
    const neg = head.v === "unless";
    let cond = this.expr();
    if (neg) cond = { ...this.pos(head), k: "un", op: "!", e: cond };
    if (this.isKw("then")) this.next();
    const then = this.statements(() => this.isKw("elsif") || this.isKw("else") || this.isKw("end"));
    let els: Node[] | null = null;
    if (this.isKw("elsif")) {
      els = [this.ifStatement()];   // consumes the shared `end`
      return { ...this.pos(head), k: "if", cond, then, els };
    }
    if (this.isKw("else")) {
      this.next();
      els = this.statements(() => this.isKw("end"));
    }
    this.expectKw("end");
    return { ...this.pos(head), k: "if", cond, then, els };
  }

  private expr(): Node {
    let l = this.notExpr();
    while (this.isKw("and") || this.isKw("or")) {
      const op = this.next();
      this.skipNl();
      const r = this.notExpr();
      l = { ...this.pos(op), k: "logic", op: op.v as "and" | "or", l, r };
    }
    return l;
  }

  private notExpr(): Node {
    if (this.isKw("not")) {
      const t = this.next();
      return { ...this.pos(t), k: "un", op: "!", e: this.notExpr() };
    }
    return this.assign();
  }

  private assign(): Node {
    if (this.is("id") && this.peek().t === "op" && ASSIGN.has(this.peek().v)) {
      const name = this.next();
      const op = this.next();
      this.skipNl();
      const value = this.assign();
      this.locals[this.locals.length - 1].add(name.v);
      return { ...this.pos(name), k: "assign", name: name.v, op: op.v, value };
    }
    return this.cmp();
  }

  private cmp(): Node {
    let l = this.range();
    while (this.cur.t === "op" && CMP.has(this.cur.v)) {
      const op = this.next();
      this.skipNl();
      l = { ...this.pos(op), k: "bin", op: op.v, l, r: this.range() };
    }
    return l;
  }

  private range(): Node {
    const l = this.add();
    if (this.isOp("..") || this.isOp("...")) {
      const op = this.next();
      return { ...this.pos(op), k: "range", from: l, to: this.add(), excl: op.v === "..." };
    }
    return l;
  }

  private add(): Node {
    let l = this.mul();
    while (this.isOp("+") || this.isOp("-")) {
      const op = this.next();
      this.skipNl();
      l = { ...this.pos(op), k: "bin", op: op.v, l, r: this.mul() };
    }
    return l;
  }

  private mul(): Node {
    let l = this.unary();
    while (this.isOp("*") || this.isOp("/") || this.isOp("%")) {
      const op = this.next();
      this.skipNl();
      l = { ...this.pos(op), k: "bin", op: op.v, l, r: this.unary() };
    }
    return l;
  }

  private unary(): Node {
    if (this.isOp("-") || this.isOp("!")) {
      const op = this.next();
      return { ...this.pos(op), k: "un", op: op.v, e: this.unary() };
    }
    return this.postfix(this.primary());
  }

  private postfix(e: Node): Node {
    for (;;) {
      if (this.isOp(".")) {
        this.next();
        this.skipNl();
        const name = this.next();
        if (name.t !== "id" && name.t !== "kw") this.fail("expected a method name after '.'", name);
        const args = this.parenArgs();
        const block = this.block();
        e = { ...this.pos(name), k: "call", recv: e, name: name.v, args: args ?? [], block };
      } else if (this.isOp("[") && !this.cur.sp) {
        this.next();
        const idx = this.expr();
        this.expectOp("]");
        e = { ...this.pos(), k: "index", recv: e, idx };
      } else {
        return e;
      }
    }
  }

  /** `(a, b, key: c)` directly after a name, or null when there are no parentheses. */
  private parenArgs(): Node[] | null {
    if (!this.isOp("(") || this.cur.sp) return null;
    this.next();
    this.skipNl();
    const args = this.argList(() => this.isOp(")"));
    this.skipNl();
    this.expectOp(")");
    return args;
  }

  /** Arguments up to `stop`; `key: value` pairs are gathered into one trailing hash. */
  private argList(stop: () => boolean): Node[] {
    const args: Node[] = [];
    let hash: Node | null = null;
    while (!stop()) {
      if (this.is("label")) {
        const key = this.next();
        this.skipNl();
        if (!hash) hash = { ...this.pos(key), k: "hash", pairs: [] };
        (hash as Extract<Node, { k: "hash" }>).pairs.push([key.v, this.expr()]);
      } else {
        args.push(this.expr());
      }
      if (this.isOp(",")) {
        this.next();
        this.skipNl();
      } else break;
    }
    if (hash) args.push(hash);
    return args;
  }

  /** A `do |x| ... end` or `{ |x| ... }` block after a call. */
  private block(): Block | null {
    if (this.isKw("do")) {
      const t = this.next();
      return this.blockBody(t, () => this.isKw("end"), () => this.expectKw("end"));
    }
    if (this.isOp("{")) {
      const t = this.next();
      return this.blockBody(t, () => this.isOp("}"), () => this.expectOp("}"));
    }
    return null;
  }

  private blockBody(open: Tok, stop: () => boolean, close: () => void): Block {
    this.skipNl();
    const params: string[] = [];
    if (this.isOp("|")) {
      this.next();
      while (!this.isOp("|")) {
        if (!this.is("id")) this.fail("expected a block parameter name");
        params.push(this.next().v);
        if (this.isOp(",")) this.next();
      }
      this.next();
    }
    this.locals.push(new Set(params));
    const body = this.statements(stop);
    this.locals.pop();
    close();
    return { ...this.pos(open), params, body };
  }

  private primary(): Node {
    const t = this.cur;
    const p = this.pos(t);
    switch (t.t) {
      case "num": this.next(); return { ...p, k: "num", v: t.num, int: !t.v.includes(".") };
      case "str": this.next(); return { ...p, k: "str", v: t.v };
      case "sym": this.next(); return { ...p, k: "sym", v: t.v };
      case "kw":
        if (t.v === "true" || t.v === "false") { this.next(); return { ...p, k: "bool", v: t.v === "true" }; }
        if (t.v === "nil") { this.next(); return { ...p, k: "nil" }; }
        if (t.v === "if" || t.v === "unless") return this.ifStatement();
        return this.fail(`unexpected '${t.v}'`);
      case "op":
        if (t.v === "(") {
          this.next();
          this.skipNl();
          const e = this.expr();
          this.skipNl();
          this.expectOp(")");
          return e;
        }
        if (t.v === "[") {
          this.next();
          this.skipNl();
          const items = this.argList(() => this.isOp("]"));
          this.skipNl();
          this.expectOp("]");
          return { ...p, k: "arr", items };
        }
        return this.fail(`unexpected ${this.describe(t)}`);
      case "id": return this.identifier();
      default:
        return this.fail(`unexpected ${this.describe(t)}`);
    }
  }

  private identifier(): Node {
    const t = this.next();
    const p = this.pos(t);
    const paren = this.parenArgs();
    if (paren !== null) {
      return { ...p, k: "call", recv: null, name: t.v, args: paren, block: this.block() };
    }
    // A local variable is never a command call: `x -1` is subtraction when x is a local.
    if (this.locals.some((s) => s.has(t.v))) return { ...p, k: "var", name: t.v };
    if (this.canStartArg()) {
      // After a comma the next argument always follows, so the list ends only without one.
      const args = this.argList(() => false);
      return { ...p, k: "call", recv: null, name: t.v, args, block: this.block() };
    }
    return { ...p, k: "call", recv: null, name: t.v, args: [], block: this.block() };
  }

  /** Can the current token begin a command argument (`play 60`, not `a - 1`)? */
  private canStartArg(): boolean {
    const t = this.cur;
    if (t.t === "nl" || t.t === "eof") return false;
    if (t.t === "num" || t.t === "str" || t.t === "sym" || t.t === "label") return t.sp;
    if (t.t === "id") return t.sp;
    if (t.t === "kw") return t.sp && (t.v === "true" || t.v === "false" || t.v === "nil");
    if (t.t === "op") {
      if (t.v === "[" || t.v === "!") return t.sp;
      if (t.v === "-") return t.sp && !this.peek().sp;
      if (t.v === "(") return t.sp;
    }
    return false;
  }
}
