# PiStudio — TODO

## Resume here

- Code regions tasks 1–9 are done (last commit `1609487`). The finished items are in `docs/CHANGELOG.md`, under "Code regions".
- The listening example matches Sonic Pi 4.6.0's log on all 32 notes (`src/code/expand.sonicpi.test.ts`; details in `docs/CHANGELOG.md`).
- Now: theory functions and convert to notes (tasks under Now).
- Waiting on: the licence of `rand-stream.wav`. Release builds refuse code regions that use random numbers until it is settled.
- Backlog: the `.rb` export refuses a song that contains the right half of a split code region.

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
6. Song files use the `.pistudio` extension, format id `"pistudio"`, version 3 since task 7 (`code.offsetBars`; M1.2 made version 2; a version 1 or 2 build refuses version 3 as newer; versions 1 and 2 still open). Songs in the pre-rename format are not opened (decided 2026-12-16). Newer versions are refused.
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
  - Decisions (approved 2026-12-22): pass = the pattern length (default 1 bar), repeated to fill the region. Sample and with_fx report "not played yet" until their phase. Notes ring past their pass; the region end cuts. `use_synth` carries across passes (`lang/sound.rb:4027-4032`, `live_loop` in `lang/core.rb:2260`). A code region starts on its track's synth. Caps: 100,000 loop iterations per pass, 200,000 steps per pass, 4,000 events per pass, 20,000 events per region (measure, lower if the UI blocks over 100 ms). Overrun and pass end use a 1e-6 beat tolerance. Random table from a git-ignored local extract; release builds refuse to bundle it until the licence is confirmed. File format v3 (`code.offsetBars`; v1 and v2 still open). Take over a code region goes whole to a new "<track> (take)" track. Milestone 2 (editor, guards, `.rb` export) starts only after the listening check.
  - Milestone 1: one hardcoded code region audible end to end. One commit per task, each after `/code-review` and `npm run test:all`.
    - Backlog (code, review of M1.1): `runPass` rethrows an exception that is neither EvalError nor CodeError after clearing `state.spill`, so a carried note is lost and the state is half-updated. No input reaches it today (every reachable failure is an EvalError); fix with a test when an internal throw is reachable.
  - Task 7 and 8 decisions (2026-12-22, approved): split: both halves keep code and seed; the right half stores its offset from the original start and continues from there, including a cut in the middle of a pass (test: the events before and after a split are identical to the unsplit region). Duplicate: same seed; task 8 adds a "New seed" action. Recording over a code region: the take goes whole to a new track named "<original> (take)"; the code region and its performance both survive. No interim guard: task 7 lands before task 8. Each fix ships with a store or take test that fails without it. Open until task 7: until then, do not split, duplicate or record over a code region in a song (`store.ts` copies `code` into both halves; `takes.ts` `placeTake` removes an overlapping code region and the take loses its code).
  - Backlog: normal-track `rrand` uses a time-based seed (`sequencer.rs`), so two bounces of a song with rrand differ; code regions do not.

  - Milestone 1 is closed: the user's listening check of M1.6 passed (2026-12-22).
  - Decisions for milestone 2 (user, 2026-12-22): track synth params stay ignored for code regions. Deviations (1) per-event drop for sample/with_fx/unknown synth, (2) muted tracks spend no budget and (4) pass length 0 is an error are accepted; every dropped note shows a visible error and counts for the bounce warning. Deviation (3) is rejected: a bounce warning is a dialog with Continue and Cancel.

- [ ] Code regions: theory functions, proof against Sonic Pi 4.6.0, convert to notes (plan approved 2026-12-23). One commit per task, each with tests, a mutation check, `npm run test:all` and `/code-review`. Tasks 1–6 run through; then stop for the user's log; then 7, then 8–11.
  - [x] 1. Note names as `note.rb` (`src/code/theory.ts`); `#` names are an error in code regions that suggests `s` — verify: unit tests; a saved region that no longer parses shows an error instead of throwing
    - Verified: theory.test.ts (note names, # errors, saved code that no longer parses); mutations (default octave 3, # check off, compile guard off) fail it; /code-review medium: four findings fixed test-first, `play "r"` left as an error as Sonic Pi does; test:all passes.
  - [x] 2. `scale`, `chord`, `chord_invert`, `degree`, `chord_degree` — verify: exhaustive Ruby oracle on Sonic Pi's own files; NOTICE credits the tables
    - Verified: theory.oracle.test.ts checks 1379 cases against Sonic Pi 4.6.0 (every scale, chord and degree in its tables; inversions; num_octaves edge cases; keyword and prefix forms, which Sonic Pi raises on too). scripts/oracle/gen_theory_tables.py regenerates src/code/theoryTables.ts exactly. Mutations fail the tests: odd chord_degree notes, wrong koma, negative octaves, infinite degree, ring refused by choose, inversion work not charged, step cap removed, chord false not default, empty choose draws nothing, empty ring gives nil. Review (medium) round 2: choose on an empty list fixed test-first (Sonic Pi gives nil for an array, ZeroDivisionError for a chord or ring); the other findings were checked against Sonic Pi and pinned by oracle cases. test:all passes.
  - [x] 3. `spread`, `knit`, `one_in`, `each`/`map` on rings — verify: oracle for spread and knit; draw tests for one_in
    - Verified: theory.oracle.test.ts (spread for every accent and size pair up to 8 by 8, with rotations; knit; ring each and map; all against Sonic Pi 4.6.0); theory.test.ts: one_in draws as rrand_i(1, n) does (one_in 1 and below 1 draw nothing), each and map on rings, a negative accent count is an error, a rotation beyond the limit is an error, knit's total counts against the step budget. Mutations fail: one_in 0 and 1 draw, redistribute order (equivalent: no output differs for any pair up to 40; kept as Sonic Pi has it), rotate to the right, ring each skips its block, knit rounds, negative accent check removed (the mutated code never finishes), knit not charged, rotate limit removed, spread size cap off. Review (medium) round 3: negative accents were an infinite loop, now an error as Sonic Pi's ArgumentError; knit's total counts against the step budget; the redundant map removed; tests added. Deviations: spread rotation limit 1000 and size limit 4096, knit counts against the step budget (Sonic Pi has no such limits). test:all passes.
  - [x] 4. Chords in `play`, `play_chord` (amp ÷ count, nil/:r in a list is an error); `pitch:` added to the note — verify: unit tests citing `sound.rb`
    - Verified: theory.test.ts 'chords in play' (43 tests in the file pass): a list plays at once with the amp split by its size, rests included (sound.rb 3577-3579: amp || 1.0, divided by notes.size; the nil and :r rests are skipped at 3584 (`if note`)); an empty list plays nothing; play_chord takes a list (error otherwise); a ring and a ticked ring; pitch: moves a note or a chord and is not a synth param (sound.rb 4155). A chord's amp is 1 over its size whatever the synth's default: normalise_args! fills no absent defaults (sound.rb 3410-3440), so the review's suggested fix was not applied, and a test pins the current rule. Mutations fail the tests: amp not split, rests counted in the split, pitch ignored, play_chord takes a number, a rest played as a note. Review (medium): the synth-default finding was checked against sound.rb and does not hold; the ring and play_chord pitch gaps are tested. Deviation from the plan: nil and :r inside a list are rests, not an error (Sonic Pi plays them as rests). test:all passes.
  - [x] 5. `duration:` and `play_pattern_timed` — verify: unit tests citing `sound.rb`
    - Verified: theory.test.ts 'duration: and play_pattern_timed' (55 tests in the file pass): duration: is the sustain less the attack, decay and release given, never below 0, and a given sustain wins (sound.rb 3708-3718, checked against Sonic Pi 4.6.0 source: release is subtracted, absent ones count 0); a non-number attack, decay or release is an error; play_pattern_timed plays each note for its time from the ring (which repeats), sleeps it, plays a chord from a list, and an overrun points at that call. Pinned: an empty notes list and an unused time raise nothing, as Sonic Pi reads only the times it uses. Mutations fail the tests: sustain subtracts sustain instead of release, sustain not floored, a given sustain ignored, times do not repeat, the pattern does not sleep, the overrun position not updated, a non-number release accepted. Review (medium): the non-number error and the overrun test were added; the empty-list and unused-time findings contradict Sonic Pi and are pinned instead; the sustain: nil finding is already a refusal (not silent), and the difference from Sonic Pi is in the backlog. test:all passes.
  - [x] 6. `docs/examples/theory.rb` + `theory.pistudio` — verify: same code in both; expands with no errors; the user runs the `.rb` once
    - Verified: theory.example.test.ts (4 tests: same code line for line; expands with no errors; notes inside the region; no assignment to a Sonic Pi function name). The user ran the `.rb` in Sonic Pi 4.6.0: the first run stopped on `line` (fixed in 70bcfa8); the second ran run 6 to the end (log transcribed in task 7).
  - [x] 7. The log as a fixture with a test; the first mismatch is explained and work stops — verify: the test passes against the log
    - Verified: theory.sonicpi.test.ts (4 tests pass, the run-6 comparison runs with the local random table): run 6 (50 notes) and run 7 (`play [:e3, :r, :b3]`) read the log as Sonic Pi prints it: a chord's logged amp divided by its list size with rests counted (sound.rb 3574, 3578-3579); pitch: exempt, the note carries the shift; every other param one-sided fails. Fixtures are transcribed from screenshots and marked so. Mutations: amp split removed fails 2 tests; pitch shift removed fails the run-6 test; interp.ts restored. Re-transcription compared with the first one: no note or header line differed; the Starting/Completed lines and the header comment were added. Review (medium): the nil check and the doc comment fixed; the rest logged as backlog. Limitation: the run-6 test is skipped without the local random table. test:all passes.
  - [x] 8. Catalogue defaults match the bundled synthdefs — verify: test over the `.scsyndef` files; if not, report, and notes store every param
    - Verified: synthCatalog.test.ts regenerates the catalogue from the 46 bundled `.scsyndef` files and compares it with the committed JSON (passes). Mutation: one default in synthCatalog.json changed to 99 fails it; restored. No default differs, so the notes need no extra stored params for this; the conversion stores every param the expansion gives (task 9).
  - [x] 9. Conversion to notes (`src/code/toNotes.ts`). Fractional pitches (rrand, makam scales) keep their exact value if Note, sequencer and `.rb` export can carry it, else refuse and name the first note; never round. One synth on a track that holds nothing else: switch the track's synth instead of adding a track — verify: same OSC args and times before and after; two identical simultaneous notes both survive; `40.times { sleep 0.1 }` converts
    - Verified: toNotes.test.ts (13 tests): a play becomes a note at its step, its args are the expansion's (amp × velocity 1, every other param stored as given); two identical notes both survive; a fractional pitch stays exact; 40 sleeps of 0.1 convert; an off-grid time is refused naming the note; split regions, no random table, two synths and a track with other regions are refused; a note's length stops at the region's end; the track's stored knobs are reported (synth's own params only). regionAsNotes: save, reopen and export keep 53.123456789. exportRb.test.ts: a pitch keeps its digits; a computed time is 12 significant digits; fader values keep 4 decimals. Mutations fail the tests: grid check, other-regions refusal, velocity, length clip, knob filter, pitch rounded, sleep at full precision. Review (medium, twice): the tooltip label for a fractional pitch (fixed, pitchName.test.ts), the sleep drift (fixed), the fader rounding that I had widened (restored to 4 decimals), the length tail (clipped), the knob filter (fixed); MIDI rounding and the expansion cache key are in the backlog. test:all passes.
  - [ ] 10. Store action (one undo) and dialogs; say when a stored value makes a track knob do nothing on converted notes — verify: store and UI tests
  - [ ] 11. Piano roll: params marker and tooltip (same knob notice); resizing drops the stored sustain — verify: component tests
  - Backlog: non-numeric options on `play` are ignored silently.
  - Backlog: `pitch:` and `amp:` that are not numbers are ignored silently (a symbol pitch plays unshifted; a string amp on a chord is replaced by 1). Sonic Pi would refuse them.
  - Backlog: `play :c99999999` (an octave with many digits) is not refused; the note value goes to the synth. Predates task 7 (`noteFromName`).
  - Backlog: `chord_degree` past two octaves may return a short ring with no error; check chord.rb `resolve_degree` (task 2 oracle does not cover it).
  - Backlog: the run-6 comparison (`theory.sonicpi.test.ts`) is skipped without `.engine-cache/rand-stream.wav`, so CI does not run it. The random table cannot be committed until its licence is settled.
  - Backlog: the MIDI export rounds a fractional pitch (`midiFile.ts` Math.round) with no warning; a converted note can carry one now (task 9).
  - Backlog: the expansion cache (`expand.ts`) keys on whether the random table is loaded, not its contents; a reloaded table of the same length could return stale events to the conversion.
  - Backlog: PiStudio accepts assigning to a Sonic Pi function name (`line = ...`) that Sonic Pi refuses at preparse (`PreParser.preparse`, runtime.rb 952); the check needs the vec-fn list from the bundled docs.
  - Backlog: a nil option (`play 60, sustain: nil`) is refused; Sonic Pi drops nil options before it reads them (`purge_nil_vals!`, sound.rb 3834), so it plays. Refusing is the safe side until it is fixed.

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
