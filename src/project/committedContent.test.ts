// What the repository commits: no home folder of a real user in any tracked file (only the placeholder /Users/me),
// and audio only where the project generated it. It reads the index and the blobs it points to (`git ls-files -s`,
// `git cat-file --batch`), so it checks what is committed, not what is on disk. A symlink is checked by its target text.
//
// Limits: a home path inside a compressed container (zip, docx, gz) is not seen; tracked files are read as bytes.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

/** Audio by file name. Content is checked too (below), so a renamed recording is still caught. */
const AUDIO_NAME = /\.(wav|wave|aif|aiff|caf|au|snd|flac|mp3|m4a|mp4|aac|ogg|opus|wma|pcm|raw|w64|rf64)$/i;

/** Audio the project generated, pinned by content. The golden reference is PiStudio's own bounce of the golden test song. */
const GENERATED_AUDIO: Record<string, string> = {
  "src-tauri/tests/golden/golden-2bars.wav": "18139fff7475182037bac85f72c7cc14177012368719dfbff1912bd45acfd009",
};

/** A user's home folder in a path: /Users/<name>, \Users\<name>, /home/<name>, in any letter case. The name is any run
 *  of characters that are not separators, quotes, spaces or punctuation (so accents count). The placeholder is
 *  /Users/me followed by a separator, space, quote, closing punctuation or the end: write it with no dot after it. */
const NAME = "[^\\/\\\\\\s'\"`<>:*?|(),;\\[\\]{}]+";
const HOME_PATH = new RegExp(
  `[\\/\\\\]+users[\\/\\\\]+(?!me(?![^\\/\\\\\\s'"\`),;\\[\\]{}]))${NAME}`
  + `|(?<![\\w.:\\/\\\\])\\/home\\/${NAME}`
  + `|\\/Users\\/me\\/\\.\\.`,
  "gi",
);

type Entry = { mode: string; sha: string; path: string };

function indexEntries(): Entry[] {
  const out = execFileSync("git", ["ls-files", "-s", "-z"], { cwd: REPO, encoding: "utf8" });
  return out.split("\0").filter(Boolean).map((line) => {
    const m = line.match(/^(\d{6}) ([0-9a-f]+) \d\t([\s\S]*)$/);
    if (!m) throw new Error(`unexpected git ls-files line: ${line}`);
    return { mode: m[1], sha: m[2], path: m[3] };
  });
}

/** The committed bytes of every blob, read in one `git cat-file --batch` call (one process, not one per file). */
function blobs(list: Entry[]): Map<string, Buffer> {
  const shas = [...new Set(list.filter((e) => e.mode !== "160000").map((e) => e.sha))];
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: REPO, input: shas.join("\n") + "\n", maxBuffer: 1024 * 1024 * 1024,
  });
  const map = new Map<string, Buffer>();
  let pos = 0;
  for (const sha of shas) {
    const nl = out.indexOf(0x0a, pos);
    const [got, type, size] = out.subarray(pos, nl).toString("latin1").split(" ");
    if (got !== sha || type === "missing") throw new Error(`git cat-file could not read ${sha}`);
    const start = nl + 1;
    map.set(sha, out.subarray(start, start + Number(size)));
    pos = start + Number(size) + 1;
  }
  return map;
}

const head = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString("latin1");

/** Audio by its first bytes. RIFF and FORM are only audio with a WAVE or AIFF subtype (WebP and AVI are RIFF too). */
const isAudioBytes = (b: Buffer) => {
  if (head(b, 0, 4) === "RIFF" && head(b, 8, 12) === "WAVE") return true;
  if (head(b, 0, 4) === "RF64") return true;
  if (head(b, 0, 4) === "FORM" && (head(b, 8, 12) === "AIFF" || head(b, 8, 12) === "AIFC")) return true;
  if (head(b, 4, 8) === "ftyp" && (head(b, 8, 12) === "M4A " || head(b, 8, 12) === "M4B ")) return true;
  if (["fLaC", "ID3", "OggS", "caff", ".snd"].some((h) => head(b, 0, h.length) === h)) return true;
  return b[0] === 0xff && (b[1] & 0xe0) === 0xe0; // MPEG audio frame sync
};

const entries = indexEntries();
const BYTES = blobs(entries);
/** The committed bytes of an entry, or null for a submodule (its content is not in this repository). */
const contentOf = (e: Entry): Buffer | null => (e.mode === "160000" ? null : BYTES.get(e.sha)!);

describe("what the repository commits", () => {
  it("no tracked file names a real user's home folder (only /Users/me)", () => {
    const leaks: string[] = [];
    for (const e of entries) {
      const b = contentOf(e);
      if (b === null) continue;
      // latin1 keeps every byte, so a path is found in binary files too (not inside compressed ones).
      for (const m of b.toString("latin1").matchAll(HOME_PATH)) leaks.push(`${e.path}: ${m[0]}`);
    }
    expect(leaks).toEqual([]);
  });

  it("the audio in the repository is only what the project generated, by content", () => {
    const problems: string[] = [];
    for (const e of entries) {
      const b = contentOf(e);
      if (b === null || e.mode === "120000") continue;
      const audio = AUDIO_NAME.test(e.path) || isAudioBytes(b);
      if (!audio) continue;
      const pinned = GENERATED_AUDIO[e.path];
      if (pinned === undefined) problems.push(`${e.path}: audio-like file that is not on the generated list`);
      else if (createHash("sha256").update(b).digest("hex") !== pinned) problems.push(`${e.path}: differs from the generated file`);
    }
    for (const p of Object.keys(GENERATED_AUDIO)) {
      if (!entries.some((e) => e.path === p)) problems.push(`${p}: on the generated list but not tracked`);
    }
    expect(problems).toEqual([]);
  });
});
