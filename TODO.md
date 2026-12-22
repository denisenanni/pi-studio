# PiStudio — TODO

Plan: PiStudio, a Tauri 2 desktop app (React + TypeScript UI, Rust backend) that plays through a bundled scsynth (Sonic Pi 4.6.0 engine, see scripts/fetch-engine.sh). The Logic-style main window, MIDI keyboard, save/open, MIDI files, `.rb` export and bounce are built; this file lists what is left.
sonic-browser is read-only — we copy from it, never modify it.

Rules:
- Done items move to docs/CHANGELOG.md when ticked. TODO.md stays under ~150 lines. Only important review findings get their own item; nits go in the backlog line.
- Before ticking anything: `npm run test:all` must pass. Every task includes a mutation check (break the code, show the failure, revert).
- CLAUDE.md: `/code-review` before every commit; slow/failing-condition test for changes touching threads, locks or OSC waits

## Decisions & constraints

1. The app's scsynth listens on UDP 57130 (`SCSYNTH_PORT`, `process.rs`), not 57110 (Sonic Pi's). Bounce tests use 57160.
2. The engine is bundled from a pinned Sonic Pi 4.6.0 arm64 release (`scripts/fetch-engine.sh`). Nothing in `src` or `src-tauri/src` points into `Sonic Pi.app`.
3. Export (`exportRb.ts`) uses the same `noteEnvelope` (`engine/preview.ts`) as playback. Notes are cut at the region end.
4. Stretched sample tracks export as `beat_stretch:` (`exportRb.ts`).
5. While musical typing is on (keyboard panel open, ⌘K), letter keys play notes, and the C and K shortcuts are off (`KeyboardPanel.tsx`).
6. Song files use the `.pistudio` extension, format id `"pistudio"`, version 1 (`projectFile.ts`). Songs in the pre-rename format are not opened (decided 2026-12-16). Newer versions are refused.
7. The renamed app does not read the old autosave, Open Recent or localStorage (decided 2026-12-16).
8. Live MIDI plays from the Rust MIDI callback, straight to scsynth. The target is the list of armed tracks; a bounce sends none.
9. Bounce tail: silence is below −72 dB for 0.5 s (`SILENCE` in `bounce.rs`), because the level monitor reads close to RMS.
10. A restart is refused while a bounce runs. A bounce on a dead engine is abandoned, and its slot is freed.
11. A restart keeps a take in progress, as Stop does. Only loading another song discards it.
12. The test gate is `npm run test:all` (TS, cargo test, clippy with `-D warnings`). `npm run test:bounce` is separate, because it needs the audio device.
13. Run the dev app and `test:bounce` outside the Claude sandbox, which blocks CoreAudio and UDP. (Developer note.)

## Now

- [ ] Spike: third-party plugins via the VSTPlugin SuperCollider extension (VST3 first) — load one free VST3 instrument and one effect on a track, open the plugin's editor window on macOS, save/restore its state in .pistudio; check stability (a plugin crash kills scsynth) and licensing (GPL / VST3 terms) — needs the bundled app (Phase 5) — verify: instrument + effect heard in the bundled app, editor opens, state survives save/reopen; findings written here
- [ ] Code regions (approved 2026-12-21, option B: own interpreter for a Sonic Pi subset): a region holds Sonic Pi code (play, sample, sleep, rrand, choose, ring/tick, with_fx, use_synth, use_random_seed) and plays in time next to normal regions; each pass varies — verify: a code region plays in time and varies each pass
  - Decisions (approved): one stored seed per region, and the draw counter runs across passes, as Sonic Pi's live_loop does (decided 2026-12-21, option a; no seed + n); playing from pass n first evaluates passes 0..n-1; "re-roll seed" button (changes the stored seed and restarts the counter); pass length = pattern length (decided 2026-12-22); the `.rb` export keeps the same pass length as playback (pad with `sleep` or error out, no silent drift); interpreter in TypeScript, passes handed to the Rust sequencer ahead of time; plain textarea editor in phase 2, CodeMirror in phase 4.
  - Blocker for shipping the table: `rand-stream.wav` (882 KB) has no licence stated in Sonic Pi's LICENSE.md (it covers code, samples, wavetables, synthdefs and docs). Its generator `etc/buffers/generate_noise.py` only states ISC for the Perlin code. Options: ask upstream, or generate our own table (then per-seed values differ from Sonic Pi's, so PiStudio playback and Sonic Pi's `.rb` playback would not sound the same). Phase 1 does not ship the table, so it can go ahead.
  - [x] C0: Licence check — verify: Sonic Pi code MIT, quoted from LICENSE.md at tag v4.6.0 (`app/`, which includes `server/ruby/lib/sonicpi`); `rand-stream.wav` has no stated licence, so it is not shipped until decided (see blocker above)
  - [x] Phase 1a: Ruby oracle check — verify: 10/10 cases identical between Sonic Pi's own `SPRand.rand_peek` (run in the bundled Ruby 3.4.4) and `SpRandom.peek` on the real table (`diff` of both outputs, dev only, table read from the cached DMG, not committed). Route chosen: the random function as the oracle, plus hand-checked formulas from `core.rb` for rrand, rrand_i and choose. Not done: the full-runtime oracle (the spider needs ports, a settings store and real-time threads; a virtual-time shim is a multi-day job, not half a day). Also settled: the Ruby server loads in the bundled interpreter when its modules are required in the server's own order.
  - [x] Phase 1: done: `src/code/random.ts` (`SpRandom`, ported from `SPRand`; 12 tests; 3 mutation checks; differential 10/10 against Sonic Pi's `rand_peek`); `src/code/parser.ts` (lexer + parser for the subset: literals, symbols, labels as options, command calls, arrays, ranges, `.times`/`.each`/`.map` blocks, if/elsif/else/unless and modifiers, locals, `+=` etc., comments; errors with line and column); `src/code/interp.ts` (one pass into timed events; the draw counter and `use_synth` carry across passes; `use_random_seed` restarts the counter; `with_fx` tags events; `passAt` runs passes 0..n-1 first; a runtime error silences only its pass). 65 interpreter and parser tests in `interp.test.ts` (ring/tick/look review round: a method other than ring, tick and look no longer builds the list first, tick and ring index reject NaN; third review round: `sleep` rejects NaN and Infinity; second round, same way: `x!=1` lexes as `!=`, `first(n)`/`last(n)` take n, a float-start range cannot be iterated (each fix's test fails under its break); first round (30 tests then): integer division floors, Integer and Float are kept apart (`RInt`), a local followed by ` -1` is subtraction, modulo by zero is an error, loops stop after 100,000 iterations per pass; each fix has a test, and each of the four breaks fails its test); mutation checks on `passAt` (skips earlier passes), `with_fx` (no pop), `use_random_seed` (counter kept) and `%` (JavaScript modulo): each fails its test, all restored. `ring`, `tick` and `look` (`ring(...)`, `.ring`, `.tick`/`.look` on rings and lists, bare `tick`/`look` with a key, `step:` and `offset:`; ticks carry across passes as the draw counter does; hand-written expected lists, each citing core.rb or lang/core.rb lines; 7 mutation checks, each fails its test, all restored). Verification, as set out 2026-12-21: the random layer is a committed differential against Sonic Pi's own `SPRand` (`src/code/random.oracle.test.ts`, fixture from `scripts/oracle/random_oracle.rb`, synthetic table so no Sonic Pi data is shipped; 2 mutants fail). Everything else is checked against hand-written expected note lists citing Sonic Pi's source, not against a Ruby run, so there is no 20-snippet Ruby differential. Not done: `tick_set`, `tick_reset`, `tick_reset_all` (not in the subset yet).
  - Decisions (approved 2026-12-22): pass = the pattern length (default 1 bar), repeated to fill the region. Sample and with_fx report "not played yet" until their phase. Notes ring past their pass; the region end cuts. `use_synth` carries across passes (`lang/sound.rb:4027-4032`, `live_loop` in `lang/core.rb:2260`). A code region starts on its track's synth. Caps: 100,000 loop iterations per pass, 200,000 steps per pass, 4,000 events per pass, 20,000 events per region (measure, lower if the UI blocks over 100 ms). Overrun and pass end use a 1e-6 beat tolerance. Random table from a git-ignored local extract; release builds refuse to bundle it until the licence is confirmed. File format v2 (v1 still opens). Take over a code region goes whole to a new "<track> (take)" track. Milestone 2 (editor, guards, `.rb` export) starts only after the listening check.
  - Milestone 1: one hardcoded code region audible end to end. One commit per task, each after `/code-review` and `npm run test:all`.
  - [x] M1.1 Interpreter limits and errors: overrun check with tolerance; a note at the exact pass end plays once in the next pass (carried in `state.spill`); caps of 200,000 steps and 4,000 notes per pass; state after a failed pass keeps draws and ticks; `use_synth` carries across passes (`sound.rb:4027-4032`). The "not played yet" error for sample and with_fx moved to M1.4 (in expansion), since the interpreter tests rely on those events. — verify: 75 interp tests pass (`npm run test:all` green, 244 TS + 103 Rust tests, clippy, tsc). Mutations shown failing: overrun check off (the 40-sleep and overrun tests fail), spill dropped (the carry test fails). Existing "huge loop" test now uses an empty body, so the iteration cap, not the new note cap, stops it. Review round (/code-review medium): `runPasses` and `passAt` now take the pass length (mutation: drop it from `runPasses`, the carry test fails); the overrun is reported at the crossing sleep's position; a note carried into a pass that errors is dropped with that pass (pinned by a test).
  - [ ] M1.2 Data and file format v2: `Region.code { source, valid, seed }`, v1 files open unchanged, v2 round trip keeps source, last valid code and seed — verify: projectFile tests; a v1 loader (mutation: drop `code` in parse) fails the round-trip test
  - [ ] M1.3 Random table: `scripts/extract-rand-table.sh` writes `.engine-cache/rand-stream.wav` from the cached DMG (git-ignored); code that draws without it shows a clear error and never substitutes numbers; `build.rs` fails a release build if the table lands under `resources/`, `public/` or `dist/` while the confirmation constant is false, with `rerun-if-changed` on those directories — verify: test for missing file, a slow load (snapshot sent once it arrives), the build guard rejects a bundled table (cargo test)
  - [ ] M1.4 Expansion (`src/code/expand.ts`): events for one region from pass 0, Sonic Pi default time params from `synthCatalog`, cache keyed by code/seed/pass length/synth/table, total-event error, timing numbers measured (worst-case expansion + snapshot send) — verify: same seed gives the same events; consecutive passes differ; a long release overlaps the next pass; region end cuts; the timing numbers are in the TODO line
  - [ ] M1.5 Sequencer timed list: `SnapRegion.timed` (serde default), each event with its own synthdef, window `[lo, hi)` — verify: cargo tests for event times, an event exactly on a window or cycle boundary fires once, a late tick neither loses nor repeats, two bounces of the same project give identical events
  - [ ] M1.6 `docs/examples/code-region.pistudio` with one hand-written code region — verify: vitest loads it; `npm run test:all` passes; user listens in `tauri dev` (STOP here for the listening check)
  - Backlog: normal-track `rrand` uses a time-based seed (`sequencer.rs`), so two bounces of a song with rrand differ; code regions do not.

## Next

- [ ] Automation lanes per track (volume, pan, synth/FX params), drawn curves, record knob moves while playing — verify: drawn volume/cutoff curve is heard on playback; recorded moves play back
- [ ] Mixer: send/return buses (shared reverb), groups, sidechain, master limiter, pre/post-fader meters — verify: a send to a reverb bus is audible; limiter stops clipping
- [ ] Sample parameters in the Inspector for sample tracks: lpf (≈ cutoff), hpf, rate, amp/pan, envelope — the sample players (`basic_*_player`) accept them; today sample tracks only have "Stretch" — verify: user hears lpf/rate changes live on a sample track
    - Findings 2026-12-18 (not started): the bundled players are `sonic-pi-basic_stereo_player` / `basic_mono_player` (mono/stereo chosen by channels). Their parameters include attack, decay, sustain, release, rate, amp, pan, lpf, hpf (plus slide params). Their file defaults are lpf=0 and hpf=0, which would silence or be meaningless if sent as-is, so the app must send explicit values. Open question for the user: lpf/hpf are Sonic Pi MIDI-note cutoffs (top value ≈ open); confirm that convention and the ranges (lpf ~0–130, hpf ~0–130, rate ~0.1–4, amp 0–2, pan -1–1, envelope times in seconds). Work also needs the playback snapshot (Rust `sequencer.rs`) to carry sample params, with the snapshot fixture drift test.
- [ ] Licensing review (scsynth GPL-3, LGPL audio libs, MIT synthdefs, CC0 samples; VSTPlugin / VST3 before Phase 8 plugins) — verify: NOTICE complete, distribution terms written down

## Later

- [ ] MIDI import: map General MIDI program numbers to a fitting synth (today every melodic part becomes rhodey) — verify: a GM file with piano/bass/strings parts imports with fitting synths
- [ ] Instrument presets, multi-sampled instruments (piano, strings), drum kits (several samples on one track) — verify: user loads a preset/kit and plays it from the keyboard
- [ ] Audio tracks: record from an input to WAV, waveform display, import audio files onto the timeline — verify: user records a voice/guitar take and it plays back in time
- [ ] Deeper MIDI editing: velocity lane, quantise existing notes, transpose, legato, note-length tools, CC editing — verify: each tool changes the notes as expected and is undoable
- [ ] Score view and list editor — verify: notes shown match the piano roll; edits in either view sync
- [ ] MIDI effects (arpeggiator, chord trigger) — verify: holding a chord arpeggiates live and on playback
- [ ] Arrangement: markers / arrangement track (Intro / Verse / Chorus), move sections — verify: dragging a section moves all its regions
- [ ] Tempo and time-signature changes within a song — verify: playback, ruler and MIDI export follow the changes
- [ ] Track folders / summing stacks; region loops; ⌥-drag copy; marquee select across tracks — verify: each works and is undoable
- [ ] MIDI learn (map controller knobs to params) and MIDI clock sync — verify: turning a hardware knob moves the mapped param; external gear follows tempo
- [ ] Third-party plugin hosting (VST3) as instruments and in FX slots, plugin browser in the Library, state in .pistudio — after the spike; AU later (not supported by VSTPlugin, much harder) — verify: user plays a VST3 instrument through a VST3 effect, saves, reopens and it sounds the same
- [ ] Developer ID signing + notarization (needs Apple Developer Program) — verify: a notarized .dmg opens on another Mac without warnings
- [ ] Linux AppImage — verify: launches and plays on Linux

## Ideas

- [ ] Two-way code: edit the generated Sonic Pi code and the timeline updates (and vice versa; today `.rb` export is one-way) — verify: a code edit changes the regions; a region edit changes the code
- [ ] Live-coding performance mode: arrange in the DAW, then perform by changing code live — verify: user edits code while playing and hears the change on the next loop
- [ ] Highlight Sonic Pi's unusual synths/FX (tb303, prophet, dsaw, slicer, ixi_techno, krush) in the Library with ready-made presets — verify: user finds and uses them from the Library

## Review nits backlog (low priority)

- [ ] Review nits from /code-review, one line each. Fix each when its area is next touched; each fix ships with its own test.
  - Stalled scsynth confirming the close after the reply timeout: the complete recording in the temp file is deleted (keep it / finish the rename on the late confirmation) — stalled-scsynth case, TODO only
  - A local OSC send error during open/cleanup leaves the buffer slot reserved until the next boot (send result ignored) — rare; needs fault injection to test
  - Leftover `.name.pistudio-bounce-*.wav` temp files after a crash mid-bounce — clean up at the next start (not this round)
  - Loaded parameter values are not clamped to the synth's range (`.pistudio` file with cutoff 9999 → slider stops at its max, readout and sound use 9999) — pre-existing for all params, found in /code-review 2026-12-02; fix = clamp in `parseProject` from the catalog ranges, test first
  - Open from /code-review (nit): the UI side of the playhead fix (the run filter in `usePlayback.ts`) has no automated test; the Rust test covers the numbering only. Left as is: it needs a harness for the hook; add it with the next playback change.
  - Expected, not checked: the MIDI keyboard selection falls back to the default after a restart (the MIDI hub is recreated).
  - Restart button path puts the playhead back at bar 1 (the button, not the menu).
  - Component tests for a late or never-answering engine (the status retries five times, 1.5 s apart).
  - /code-review round 3 (nit): Play during a restart that then fails resolves with no engine, so `transportPlay` runs and only reports "engine not running". Fix: `usePlayback.play` should stop with the engine's error after `initEngine`. The hook has no automated test yet (see the component tests).
  - /code-review round 3 (nit): the Tauri command `engine_restart` has no test that goes through its Refused path (needs an app handle).
  - /code-review (nit): the bounce refusal while restarting is tested through the pure helper only. Removing the check in `bounce_start` would still pass the tests. A test needs an app handle, like the command.
  - /code-review (nit): `tauri.reset()` does not clear `listeners`. Only matters if a test uses `reset()` instead of the explicit clears in `AppShell.test.tsx`.
  - /code-review (nit): `AppShell.test.tsx` menu test must stay last, because the client module keeps the running engine. A teardown that stops the engine (or a separate file) would remove the ordering rule.
  - Engine client keeps state in a module variable → tests need ordering rules (AppShell menu test, toast test); add a test reset and drop the ordering rules.
