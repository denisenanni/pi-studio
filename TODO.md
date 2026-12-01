# SonicX — TODO

Plan: Tauri 2 desktop app + native scsynth (bundled from a pinned Sonic Pi release, see scripts/fetch-engine.sh), port sonic-browser Studio first.
sonic-browser is read-only — we copy from it, never modify it.

## Phase 1 — Setup
- [x] Install Rust toolchain via rustup — verify: `cargo --version` and `rustc --version` print versions
  - Verified: rustup ran; `cargo 1.100.0`, `rustc 1.100.0` (existing ~/.cargo toolchain updated from 1.92).
- [x] Scaffold Tauri 2 + React-TS + Vite project in `logic-pi/` (`src/`, `src-tauri/`) — verify: `npm install` succeeds and `cargo build` in `src-tauri/` passes
  - Verified: `npm install` 0 vulnerabilities; `cargo build` finished OK (48s). Window title set to "Logic Pi", 1280x800.
- [x] Run the app shell — verify: `npm run tauri dev` opens the app window
  - Verified: `target/debug/logic-pi` running; user screenshot shows "Logic Pi" window with Tauri starter page.

## Phase 2 — Native engine (scsynth)
- [x] Rust `engine/process.rs`: locate scsynth + plugins in Sonic Pi.app, spawn with `-u 57130 -i 0 -o 2 -U <plugins>` — verify: process starts, scsynth stdout shows "SuperCollider 3 server ready"
  - Verified: dev log shows `[scsynth] SuperCollider 3 server ready.`; `ps` shows scsynth (port 57130, not 57110 to avoid clashing with Sonic Pi) as child of `target/debug/sonicx`. Note: Claude's Bash sandbox blocks CoreAudio/UDP — dev app must run unsandboxed.
- [x] Rust `engine/osc.rs`: UDP OSC send/receive with `rosc`, `/status` polling — verify: `/status.reply` logged
  - Verified: boot polls `/status` until `/status.reply` → log `[engine] server answering — 44100 Hz`; `/notify 1` acknowledged with `/done /notify`.
- [x] Load Sonic Pi synthdefs via `/d_loadDir` — verify: `/done /d_loadDir` received
  - Verified: log `[osc] /done [String("/d_loadDir")]` then `[engine] synthdefs loaded: 164` (from `/status.reply`).
- [x] Tauri commands `engine_boot`, `engine_status`, `engine_send`, `engine_quit` + events to frontend — verify: frontend logs boot + status events
  - Verified: user screenshot — UI shows "Engine: ready", scsynth log lines, `[osc] /done /d_loadDir`, `[app] engine ready — 164 synthdefs`. Engine auto-boots on app start.
- [x] Test button plays `sonic-pi-beep` note 60 — verify: audible note
  - Verified: user clicked "Play test note" and played the beep (UI log `[app] sent /s_new sonic-pi-beep note 60`).
- [x] Load samples into buffers (`/b_allocRead`) + play one via `sonic-pi-basic_stereo_player` — verify: audible sample
  - Verified: log `[engine] samples loaded: 206` (channels/frames via chunked `/b_query`); user heard `loop_amen` (buf 119, 2ch, 1.75s). Fixed: OSC recv buffer was 1536 bytes, truncating large `/b_info` replies.
- [x] Shut down scsynth on app exit — verify: `pgrep scsynth` empty after quitting the app
  - Verified: after user quit SonicX, dev command exited 0 and `pgrep -f "scsynth -u 57130"` returned nothing; dev log shows `/done /quit` on each app restart.

## Phase 3 — Port Studio (superseded: user wants a Logic-style UI — see Phase 4)
- [x] Copy `data/`, `utils/`, `studio/` (incl. unchanged `codeGen.ts`) and needed components/CSS from sonic-browser — verify: `npm run build` type-checks (audio stubbed)
  - Verified: `npm run build` (tsc + vite) passes, 966 modules. Copied as-is plus `hooks/useSuperSonic.ts`, `hooks/useFxPlayer.ts`, `index.css`; Tone.js kept temporarily; router `Link` in Transport → plain span; `main.tsx` renders StudioPage.
- [x] `src/engine/client.ts` with the same API shape as `useSuperSonic` — verify: engine boots through the client
  - Verified: `npm run build` passes; `initEngine()` from `main.tsx` booted scsynth (log: synthdefs 164, samples 206). Audible playback through it is verified in Phase 4 task 4.
- Studio UI rejected by user ("it has to look like logic pro"); remaining Studio-port tasks replaced by Phase 4.

## Phase 4 — Logic-style main window (plan approved)
- [x] Theme + app shell + resizable/hideable panels (control bar, library, inspector, tracks, editor, mixer toggle) with placeholders — verify: user screenshot matches agreed layout
  - Verified: user screenshot 22:21 shows control bar (transport, LCD, toggles, engine dot green "scsynth"), Library with real synth list, Inspector with 2 strips, Tracks with ruler/cycle/3 tracks, Piano Roll editor. `npm run build` passes.
- [x] Project types, store (reducer + undo/redo), demo song with 3 tracks — verify: `npm run build` passes; demo song regions render in Tracks
  - Verified: `npm run build` passes; user screenshot 09:45 shows 4-track demo (Kick/Hats/Bass/Lead) with regions + step/note previews, inspector follows selected track, mixer shows per-track strips + Main.
- [x] Tracks view: ruler, playhead, cycle range, track headers, region move/resize/split/duplicate/delete with snap + zoom — verify: user does each edit; undo restores
  - Verified: user confirmed move (incl. cross-track, ⌥-copy), resize, split (⌘T at playhead), duplicate, delete, snap, zoom and ⌘Z undo all work; `npm run build` passes.
- [x] Engine routing (`engine/mixer.ts`: per-track group/bus → fx_pan strip → master basic_mixer) + scheduler (lookahead, timetagged bundles) for synth + sample tracks — verify: user hears demo song in time; cycle + mute/solo work; Stop silences
  - Verified: user heard the demo song in time through scsynth ("working good"): per-track group/bus → fx_pan strip → basic_mixer; cycle loop, live mute/solo, Stop silences. `npm run build` passes.
- [x] Editor: piano roll (synth regions) + step grid (sample regions) — verify: editing notes is heard on next pass
  - Verified: user edited notes/steps while looping and heard changes on the next pass ("works"); fixed note length → sustain (`noteEnvelope`) and stale-scheduler HMR (engine modules now full-reload). `npm run build` passes.
- [x] Library: synths/samples/FX browser with search, preview, drag to create track/region — verify: preview audible; drag creates region
  - Verified: user confirmed ("all good") click-preview of synths/samples, drag to empty space creates track + starter region that plays, drag onto same-kind track swaps instrument. `npm run build` passes.
- [x] Inspector + channel strip, Mixer view, meters via amp_stereo_monitor — verify: fader/pan/mute/solo audible live; meters move
  - Verified: user screenshot 15:57 + "works": faders/pan/balance/mute/solo live while playing, per-track + Main meters move (amp_stereo_monitor → /sonic-pi/amp). Layout fixed after first review. `npm run build` passes.
- [x] FX slots per track (with_fx chain on buses, live `/n_set`) — verify: reverb on a track audibly wet; param change live
  - Verified: user screenshots 16:02/16:06 ("amazing"): reverb on Kick (room/mix live), echo on Hats via Library drag, bypass/remove, mixer strip FX labels. `npm run build` passes.
- [x] Rust sequencer (`engine/sequencer.rs`): playback snapshot from JS, scheduler thread (10 ms tick, ~200 ms lookahead, timetagged bundles), transport play/stop/locate/update commands, position events, per-run groups for clean stop — replaces the JS timer scheduler — verify: user plays demo 2+ min while using other apps; stays in sync; 0 `late` warnings in the log for that run
  - Verified: user looped the demo 2+ min while using other apps — "stays in sync now"; fresh log shows 0 `late` warnings (was 1014 with the JS scheduler). `cargo clippy` clean, envelope unit test passes, `npm run build` passes.
- [x] UI smoothness: `backgroundThrottling: "disabled"`, playhead + meters render in isolated components — verify: `npm run build` + `cargo clippy` clean; playhead smooth while in background
  - Verified: user confirmed playhead + meters smooth ("yes"); `backgroundThrottling: "disabled"`, playhead/LCD/editor marker/meters are isolated `useLive` components. `npm run build` + `cargo clippy` clean.
- [x] Loop stretching: long samples triggered once per pattern play at the rate that fills the pattern length exactly (follows tempo) — verify: `loop_amen` region stays locked to the kick
  - Verified: user: loop_amen stays in sync with the kick; toggling "Stretch to pattern length" while playing takes effect live ("works") after fixing the stale-scsynth boot race (engine status stuck on error blocked live updates). `npm run build` + `cargo clippy` clean.
- [x] Delete track: ⌘⌫ deletes the selected track; right-click a track header → Delete Track; ⌘Z restores it (incl. while playing) — verify: user deletes the loop track, then undoes
  - Verified: user: "everything works" — ⌘⌫ and right-click → Delete Track (header, lane, region menus); undo restores. `npm run build` clean.
- [x] Duplicate + rename track: right-click → Duplicate Track (copy below with instrument, FX, mixer settings, regions); double-click name or right-click → Rename — verify: user duplicates and renames the loop track; ⌘Z undoes each
  - Verified: user: "everything works" — Duplicate Track and Rename (menu + double-click name); region menu (duplicate/split/delete); webview Reload/Inspect menu hidden. `npm run build` clean.
- [x] Metronome: click on every beat (accented beat 1) from the Rust sequencer when the metronome button / K is on, live while playing, through Main only (never exported) — verify: user hears the click in time and toggles it while playing
  - Verified: user: "metronome works" (Rust sequencer clicks via elec_tick into Main, accented beat 1, live toggle). `cargo clippy` + `npm run build` clean.
- [x] `.rb` export of the arrangement (timed `in_thread`s, `with_fx`, codeGen per region) via Tauri save dialog — verify: exported file plays the same song in Sonic Pi.app
  - Verified: user ran the exported demo (+ reverb on Bass, stretched loop_tabla) in Sonic Pi.app — "works". New exporter `src/project/exportRb.ts` (same envelope/stretch rules as playback) instead of Studio codeGen; Save dialog via tauri-plugin-dialog + `save_text_file` command; ⇧⌘E. Build + clippy clean.
  - Note: stretched sample tracks (`stretchEnabled`) export as `sample :name, beat_stretch: stretchBeats(pattern)`.
  - Note: export must use the same note envelope as playback (`noteEnvelope` in `engine/scheduler.ts`: when a release is set, sustain = note length).
- [x] Cleanup: remove old Studio files, Tone.js, `hooks/useFxPlayer.ts` — verify: `npm run build` and `cargo clippy` clean
  - Verified: removed `src/studio/`, `src/hooks/`, `src/utils/`, `src/index.css`, unused `data/chords.ts` + `data/loopDurations.ts`, Tone.js, the old `useEngine` hook and `silenceAll`; `npm run build` (47 modules) + `cargo clippy --all-targets` clean, `cargo test` passes.

## Phase 5 — Packaging (postponed 2026-11-14; bundling moved up 2026-11-15 — do it before Phase 8)
- [x] Plan bundling scsynth/plugins/synthdefs/samples — verify: plan approved
  - Verified: user approved the plan 2026-11-15 (bundling only; ad-hoc signing; engine files from a pinned Sonic Pi 4.6.0 arm64 release download; test = user deletes Sonic Pi.app). Signing/notarization, Linux and licensing split out below.
- [x] Bundle scsynth, its plugins, the synthdefs and the samples into the app (no paths into Sonic Pi.app) — verify: the built app runs and plays on a Mac / user account without Sonic Pi installed
  - Verified: all four sub-tasks below pass; release and dev builds play with Sonic Pi.app deleted.
  - Why first: Phase 8 adds more native pieces (VSTPlugin, disk recording for bounce) — every hardcoded Sonic Pi.app path added now is one more to rip out later; and the plugin spike must be tested inside a real bundled app, not only the dev build.
  - [x] `scripts/fetch-engine.sh` + `npm run fetch-engine`: download the pinned Sonic Pi 4.6.0 arm64 DMG, check SHA-256, mount read-only, copy scsynth + 8 dylibs + 28 plugins + synthdefs + samples + licences into `src-tauri/resources/engine/` (git-ignored), write VERSION; skip when up to date; run before dev/build — verify: checksum passes; second run skips; every file byte-identical to the installed Sonic Pi.app (`cmp`)
    - Verified: SHA-256 matched the official release notes; second run printed "up to date"; `cmp` of all 408 files vs /Applications/Sonic Pi.app → 0 differences; scsynth signature intact (`codesign -v`). 42 MB. Note: the DMG has a licence agreement, auto-accepted ("Y", PAGER=true) so the mount isn't cancelled.
  - [x] Tauri bundles `engine/` as a resource (ad-hoc signing, arm64); `EnginePaths::resolve` uses `SONICX_ENGINE_DIR` or the app's resource dir, no Sonic Pi.app paths left — verify: dev log shows the engine folder under `target/` and the demo plays; `grep "Sonic Pi.app"` in src finds nothing
    - Verified: dev log `[engine] using …/src-tauri/target/debug/engine/supercollider/Resources/scsynth`, 164 synthdefs + 206 samples loaded; user: demo plays ("works"); grep for Sonic Pi.app / SONICX_SONIC_PI_APP in src + src-tauri/src → nothing; clippy clean. (arm64: the build host default; scsynth is arm64-only.)
  - [x] Release build — verify: `npm run tauri build` gives SonicX.app + .dmg; `otool -L` on the bundled scsynth resolves to bundled libs; `codesign --verify --deep` passes; the app launches and plays the demo
    - Verified: build OK → SonicX.app (45.6 MiB) + SonicX_0.1.0_aarch64.dmg (37.8 MiB); engine at Contents/Resources/engine (VERSION 4.6.0); scsynth → `@loader_path/../Frameworks/libsndfile.1.dylib`, all 8 dylibs present; `codesign --verify --deep --strict` OK (ad-hoc); release log `[engine] using …/SonicX.app/Contents/Resources/engine/…`, no plugin/library errors; user: demo plays ("it plays"). `spctl` rejects (expected without Developer ID → notarization item).
  - [x] Without Sonic Pi — verify: user moves Sonic Pi.app to the Trash; the release app plays the demo, samples, an FX track, MIDI keyboard, save/open; dev build still works
    - Verified 2026-11-15: user deleted Sonic Pi.app (confirmed gone from /Applications, no other copy via Spotlight); release app engine started from its bundle, user: demo, samples, FX, MIDI keyboard, save/open "it works"; dev build started from target/debug/engine, user: plays ("yes").
- [ ] Developer ID signing + notarization (needs Apple Developer Program) — verify: a notarized .dmg opens on another Mac without warnings
- [ ] Linux AppImage — verify: launches and plays on Linux
- [ ] Licensing review (scsynth GPL-3, LGPL audio libs, MIT synthdefs, CC0 samples; VSTPlugin / VST3 before Phase 8 plugins) — verify: NOTICE complete, distribution terms written down

## Phase 6 — MIDI keyboard (plan approved 2026-11-14)
- [x] MIDI input in Rust (`engine/midi.rs`, midir): list inputs, listen to all by default or one picked, hot-plug, control-bar indicator — verify: user's keyboard appears; indicator flashes when playing
  - Verified: user: keyboard detected, indicator flashes, input picker; "works". `cargo clippy` + build clean.
- [x] Live play on the armed/selected track straight from Rust: velocity, note-off fade over release, sustain pedal, pitch bend ±2, mod wheel → cutoff, sample tracks pitched by key — verify: user plays and hears the track (with FX + fader), no noticeable latency
  - Verified: user played the hardware keyboard on synth + sample tracks through FX/fader ("works"); notes played directly from the Rust MIDI callback.
- [x] Keyboard panel (bottom tab next to Editor/Mixer, ⌘K): on-screen keys light up with MIDI input, mouse play (via Rust, same path as hardware), musical typing (A–K row, Z/X octave, C/V velocity), octave + velocity controls, target track shown; piano-roll keys light up too — verify: user sees keys light when playing the hardware keyboard and plays notes with mouse + computer keys
  - Verified: user screenshot 18:00 + "works": keys light with MIDI, mouse + musical typing play the selected track; C-key typing labels fixed (A/K). Build clean.
- [x] Recording: track arm (R), Record button / R key, 1-bar count-in when metronome on, quantise (1/16 default, 1/8, Off = 1/64), cycle merge, sample tracks record hits + velocity, one undo step — verify: user records a phrase, it plays back correctly, ⌘Z removes it
  - Verified: user recorded onto Lead with live red take preview; Merge adds into the existing region, Replace swaps the recorded range, ⌘Z restores ("works"). Region building + merge/replace unit-tested (scratch scripts); count-in in Rust sequencer; anchor-at-cycle-wrap fix. Build + clippy clean.


## Phase 7 — Save / open + MIDI files (plan approved 2026-11-14)
- [x] `.sonicx` project files (JSON, versioned): native macOS menu bar (SonicX / File / Edit / Window), New ⌘N, Open ⌘O, Open Recent, Save ⌘S, Save As ⇧⌘S; window title with ● when unsaved; "Save changes?" on New / Open / close / quit; reopen last song on launch; autosave + crash recovery — verify: user saves, quits, relaunches and gets the song back; quitting with edits prompts; Open Recent works
  - Verified: user saved, quit and relaunched (song back), got the Save prompt on quit with edits, opened via Open Recent ("all works", 2026-11-15).
- [x] Export MIDI file (.mid, SMF type 1: tempo, time signature, one track per SonicX track, drum/sample tracks on channel 10 with General MIDI notes) — verify: the file opens in Logic/GarageBand with the right notes, tempo and track names
  - Verified: user exported a .mid and confirmed it opens correctly ("export works").
- [x] Import MIDI file opens it as a new song ("Save changes?" first; melodic → Rhodey synth tracks, channel 10 → sample tracks via a GM drum map; tempo + time signature from the file; named after the file; no file path, so ⌘S asks where to save; counts as unchanged until edited) — verify: user imports a .mid with the demo open, gets the prompt, then a new song that plays back correctly with no demo tracks
  - Changed 2026-11-15: user found the first version (adding tracks to the open song) imported on top of the demo. Then: asking "Save changes?" on an untouched import was annoying → clean until edited.
  - Verified: user imported a .mid as a new song, it played back, no prompt when untouched ("all works", 2026-11-15). tsc clean.


## Bugs
- [x] Silent playback: sometimes after a restart / opening a song, every note fails with `/s_new Group 2000xx not found` (sequencer run groups created fine, then removed silently — suspect two copies of the frontend mixer re-creating track groups 31000/31100+). Plan: temporary logging of every group create/free with its source + `initMixer` + page load, reproduce, fix; plus a safety net (sequencer re-creates its run groups on "Group not found") — verify: several restarts / song opens / MIDI imports, Play after each, no "Group not found" in the log and the user hears it every time
  - Cause (found with temporary group create/free logging): a Play pressed while the engine booted was cancelled 11 ms later by the startup "stop leftover sequencer" effect (usePlayback). Fix: that stop now runs inside initEngine before the engine counts as ready; effect removed; logging removed. Verified: user pressed Play during startup and it played ("seems working"); tsc + clippy clean. The "Group not found" lines right after Stop are expected (queued notes of a stopped run).
- [x] Loading another song (New / Open / Open Recent / Import MIDI / launch reopen / recovery) stops playback, drops a take in progress, playhead to bar 1; cancelling the Save prompt keeps playing — verify: user opens / imports / New while playing → it stops at bar 1; Cancel on the prompt keeps the old song playing
  - Verified: user opened / imported / New while playing → stopped at bar 1; Cancel kept playing ("works good", 2026-11-15). tsc clean.
- [x] Cycle band like Logic: taller band; drag the middle of the range to move it (keeps length), drag an edge to resize, drag in empty band space to draw a new range, click toggles; range stays visible but greyed when the cycle is off (so C visibly toggles) — verify: tsc clean; user moves, resizes, redraws and toggles the cycle (click and C) and sees it greyed when off
  - Verified: tsc clean; user tried the five checks, only "middle drag resizes to 1 bar" failed — that was a half-applied hot reload (Fast Refresh failed for Tracks.tsx); after a clean restart user: "ok works".
- [x] Dropdowns (Snap, Rec Q, Merge, Editor bars, FX, MIDI input) give keyboard focus back after a change, so shortcuts (C, K, Space…) keep working — verify: user changes Snap, then presses C and the cycle toggles (with the keyboard panel closed)
  - First try: C "didn't work" because the keyboard panel's musical typing was on (C/V = velocity, like Logic) → retest with the panel closed (⌘K).
  - Verified: one document-level `change` listener in AppShell blurs any `<select>`; tsc clean; user retested with the panel closed: "test passed".
- [x] Keyboard panel: hint next to "Musical typing" saying letter keys play notes (Z/X octave, C/V velocity), so shortcuts like C and K are taken over while it's on (user chose Logic's behaviour, 2026-11-15) — verify: tsc clean; user sees the hint with musical typing on, not with it off
  - Verified: tsc clean; first version was cut off (user screenshot) → shortened, wraps to 2 lines, full text on hover; user: "works now".

## Automated tests (plan approved 2026-11-15) — gate before ticking anything: `npm run test:all` (npm test + cargo test + cargo clippy -D warnings); every task includes a mutation check (break the code, show the failure, revert)
- [x] Test infrastructure: Vitest + `npm test` / `test:all` scripts; `src/test/` helpers (Tauri mock, OSC capture, project builder); smoke test `dbToAmp` — verify: `npm test` runs green; mutation check on `dbToAmp`
  - Verified: Vitest 3.2.7 (`vitest.config.ts`, node env, global Tauri mock in `src/test/setup.ts`); `npm run test:all` green (2 TS tests, 1 Rust test, clippy `--all-targets -D warnings`); mutation `db / 20` → `db / 10` made the test fail ("expected 0.251 to be close to 0.501"), reverted → green.
- [x] TypeScript unit tests: store reducer + undo/redo, region move/copy/resize/split/duplicate/delete; `placeTake` merge/replace + `buildRecordedRegion` quantise; MIDI export→import round trip (notes, tempo, time signature, drums via GM); `.sonicx` round trip, missing fields, newer version refused, bad JSON (+ `fixtures/sonicx/` for future versions); `exportRb` targeted assertions; `stretch` — verify: `npm test` green; mutation check per module
  - Verified: 62 tests in store/takes/midiFile/projectFile/exportRb test files (+ fixture `fixtures/sonicx/v1-demo-plus-import.sonicx`); `npm run test:all` green. Mutations, each killed then reverted: deleteTrack keeps regions; replace keeps notes; 1/8 quantise → 1/16; newer version accepted; muted tracks exported; stretch rate inverted; DRUM_CH 9→8 — this one first SURVIVED (round trip used the same constant both ways), so the test was rewritten to check the exported bytes (status 0x99) and import a hand-built channel-10 file → killed.
- [x] TypeScript OSC boundary (mocked engine captures bundles): mixer add track → groups/strip/meter, delete track frees its group, FX chain rebuild, fader `/n_set`, mute/solo; `buildSnapshot` metronome only when on; `bounceStart` sends no metronome — verify: `npm test` green; mutation check (skip the track `/n_free`, keep the metronome in bounce)
  - Verified: `src/engine/oscBoundary.test.ts` (9 tests, fresh engine modules per test via `freshEngine()`); `npm run test:all` green (71 TS tests). Mutations killed then reverted: no `/n_free` on track delete; bounce with `metronome: true`; mute/solo ignored in strip amp; FX group not freed before rebuild.
- [x] Rust: sequencer behind a `BundleSink` trait + injectable clock + RNG seed; tests with a capture sink and fake clock: 2-bar demo `/s_new` list + timetags (fixture snapshot generated by Vitest), tempo scaling, cycle wrap, count-in, end of song, stop frees run groups, metronome only when present, `start_at`; `bounce_snapshot` + `TailDetector` extracted and tested — verify: `cargo test` + clippy green; mutation check (cycle-wrap condition, metronome in `bounce_snapshot`); app still plays (user)
  - Verified: 18 Rust tests (sequencer harness + `bounce.rs` tests; fixtures `src-tauri/tests/fixtures/demo*.snapshot.json` written and drift-checked by `src/test/fixtures.test.ts`); `npm run test:all` green (73 TS, 18 Rust, clippy). Mutations killed then reverted: cycle-wrap condition, metronome kept in `bounce_snapshot`, run groups not freed on stop, fixed RNG seed, tail silence threshold; two first SURVIVED (count-in silence: test started at bar 1; `start_at`: harness clock made it equivalent) → tests strengthened (count-in from bar 3; clock 150 ms early) → killed. User: demo plays, bounce works; `bounce-check.wav` 7.3 s, first sound 0.4 ms, 0 late.
- [x] Audio golden test: 2-bar fixture (kick, hats, tb303) rendered by `scsynth -N` from the sequencer's messages, compared to a committed reference (20 ms envelope ±1.5 dB, length, silence); `npm run test:audio:update`; render twice to prove determinism — verify: `cargo test` green; changing a synth param in the fixture fails it
  - Verified: `src-tauri/src/engine/golden.rs` (2 tests: vs reference, and two renders identical); fixture `tests/fixtures/golden.song.json` (mixer setup + snapshot, written by Vitest); reference `tests/golden/golden-2bars.wav`: 5.6 s, first sound at 99 ms (= the 0.1 s start), silent end, peak −12.7 dB (same as the live bounce). `npm run test:all` exit 0 (74 TS, 20 Rust, clippy). Mutations killed then reverted: fixture cutoff 80→110 ("render differs … 104 windows"), note velocity dropped from amp. Found on the way: the fake `bd_haus` was mono but the real file is stereo → test data fixed, fixtures regenerated.

## Phase 8 — Biggest gaps vs Logic (ideas, not planned yet — each needs a plan)
- [x] Bounce / export song to audio — WAV 24-bit, realtime (plan approved 2026-11-15; MP3 later) — verify: exported file plays in QuickTime and matches the song
  - Verified 2026-12-01: all sub-items ticked; `npm run test:all` and `npm run test:bounce` green; user listened to bounced WAVs.
  - [x] Rust bounce engine (`engine/bounce.rs`): disk buffer + `sonic-pi-recorder` on bus 0 and a level monitor at the tail of the root group, timetagged with the sequencer's exact start (`start_at`); range end + tail until < −60 dB for 0.5 s (min 0.5 s, max 15 s); `late` counter from the scsynth log; peak; cancel deletes the file; `engine://bounce` events — verify: clippy clean; bouncing the demo writes a WAV (`afinfo`: WAVE, 24-bit, 2 ch, 44.1 kHz, length = song + tail)
    - Verified: clippy clean; user bounced the demo twice → `afinfo`: WAVE, 2 ch, 44100 Hz, 24-bit signed int; 16.71 s = 8 bars @120 (16 s) + 0.7 s tail; first sound 0.4 ms after file start; last 0.5 s silent (−inf dB); peak −12.1 dB; 0 `late` lines in the log.
  - [x] UI: File ▸ Export ▸ Song as Audio File (.wav)… ⌘B; range = cycle if on, else bar 1 → end of last region; save dialog; metronome forced off + MIDI keyboard muted; overlay with time and Cancel / Esc; done toast with glitch and clipping warnings — verify: tsc clean; cancel leaves no file; cycle bars 3–5 gives 2 bars + tail
    - [x] Extract the bounce UI logic into `src/project/bounce.ts` (`bounceRange`, `wavPath`, `exportAudio` flow, `applyBounceEvent` overlay/toast reducer), hooks become thin wrappers; tests in `bounce.test.ts` — verify: `npm run test:all` + tsc green; mutation checks (cycle ignored, double .wav, beforeBounce before dialog, overlay kept on done, glitch warning at late 0, clip at peak > 1) fail then pass after revert
      - Verified: 16 tests in `src/project/bounce.test.ts`; tsc clean; `npm run test:all` exit 0 (90 TS, 20 Rust, clippy). All 6 mutations killed, then reverted (files restored byte-for-byte). AppShell now uses a functional state update so an early progress event can't wipe the overlay.
    - [x] User checks — verify: cycle bars 3–5 bounces ~2 bars + tail (`afinfo`); Cancel and Esc leave no file; done toast shows
      - Verified 2026-11-16 (dev build): `cycle-test.wav` → `afinfo` WAVE, 2 ch, 44.1 kHz, 24-bit, 4.75 s = 2 bars @120 (4 s) + 0.75 s tail; `cancel-test.wav` and `esc-test.wav` not on the Desktop after Cancel / Esc; no errors in the dev log; user: "tests done".
  - [x] Verification run — verify: first sound within ~5 ms of the file start; the last 0.5 s is below −60 dB with a reverb/echo ending; metronome-on vs off bounces are identical within noise (no click) and the user hears no click; CPU load produces the glitch warning, no load produces none; the user plays the WAV and it sounds like playback
    - Verified 2026-12-01: all checks automated in `npm run test:bounce` (first sound 0.36 ms, reverb tail −69 dB, matches offline render, no glitch idle / warning under load; click covered by `bounce_snapshot` unit test) + user listen (see sub-items).
    - 2026-11-16 so far: first sound 0.4 ms in every bounce ✅. Metronome-off vs metronome-off (`v-off1/2`) differ up to 9.7 dB in 87/1597 10 ms windows (realtime noise/hats vary per run), more than yesterday's on-vs-off pair (42) → that difference is run-to-run variation, not a click; fresh `v-click.wav` (metronome on, same reverb setup) vs `v-reverb.wav` (off): only 34/1985 windows > 1.5 dB (2 near a beat); at the 32 beat onsets the click file is louder on 13/32, mean −0.07 dB → no click in the file ✅ (user listening still to do).
    - ~~BLOCKED~~ (resolved 2026-12-01, see below): reverb ending (Lead + Reverb room 0.9, `v-reverb.wav` 19.9 s = 16 s + 3.9 s tail) is cut while still decaying: last 0.5 s peaks at −53.5 dB (RMS ≈ −62 dB). The tail detector's level (`sonic-pi-amp_stereo_monitor`) reads close to RMS, so "below −60 dB" triggers ~7 dB early. Needs a fix plan (stricter threshold / longer quiet time).
    - Not done yet: CPU-load bounce (`v-load.wav`), user listening check.
    - Fix + automation plan approved 2026-12-01:
    - [x] Tail detector: failing unit test (−66 dB after the end is not silence), then SILENCE −60 → −72 dB (monitor reads ≈ RMS, ~7 dB under peaks) — verify: new test fails before / passes after; `npm run test:all` green; mutation (threshold back to 0.001) kills it
      - Verified 2026-12-01: `a_quiet_tail_at_minus_66_db_is_not_silence` failed before the fix (stopped at +2.5 s, expected +4.5 s); `npm run test:all` exit 0 (90 TS, 21 Rust, clippy); mutation SILENCE = 0.001 → same failure, reverted, 7/7 pass.
    - [x] Refactor: `bounce::start()` without AppHandle; scsynth port parameter; shared WAV test helpers out of `golden.rs` — verify: no behaviour change, `npm run test:all` green
      - Verified 2026-12-01: `bounce::start()` in bounce.rs (Engine keeps a thin wrapper), `spawn_scsynth(paths, port, …)` + `EnginePaths::from_root`, helpers in `engine/testaudio.rs`; `npm run test:all` exit 0 (90 TS, 21 Rust incl. both golden tests, clippy).
    - [x] Realtime bounce harness + `npm run test:bounce` (ignored tests, bundled scsynth on a spare port) — verify: harness bounces `golden.song.json` and returns a Done event with a readable WAV
      - Verified 2026-12-01: `engine/bounce_rt.rs` boots scsynth on 57160 (/notify, synthdefs, samples, fixture setup), real Sequencer + `bounce::start`/`watch`; `npm run test:bounce` 5/5 pass (~33 s, unsandboxed). Gotchas found: the SonicX app must be closed (a second scsynth hangs in CoreAudio start-up — the test now says so); without `/notify` the level monitor is silent and every tail ran into the 15 s cap (the reverb test now also asserts the tail ended < 12 s).
    - [x] Test: first sound within 5 ms of the file start — verify: passes; mutation (recorder not timed to t0) fails it
      - Verified 2026-12-01: first sound 0.36 ms; mutation `start_recorder` timetag → None: "first sound 125.17 ms after the file start", reverted, passes.
    - [x] Test: realtime bounce matches the offline `scsynth -N` render (20 ms envelopes ±1.5 dB) — verify: passes; mutation fails it
      - Verified 2026-12-01: 0/200 windows off in 5 of 6 runs, 1/200 once (same quiet −47 dB window at 1.34 s — realtime starts notes on 64-sample blocks) → test allows ≤ 1 % of windows. Mutation `length_bars = to_bar - 1` (drops a bar): 99/200 windows off, fails; reverted, passes.
    - [x] Test: reverb ending (new fixture `bounce-reverb.song.json`, Lead + Reverb room 0.9) — last 0.5 s peak < −60 dB, file > song + 1 s — verify: fails with the old threshold, passes with the fix
      - Verified 2026-12-01: with the fix 7.5 s file (3.5 s tail), last 0.5 s peak −69 to −70 dB; with SILENCE = 0.001: 6.5 s, −55.9 dB → "tail cut while still sounding" (reproduces the original bug); reverted, passes.
    - [x] Test: no glitch warning without load (`late == 0`) — verify: passes; mutation (fake late increment) fails it
      - Verified 2026-12-01: late 0 on the golden song in every run; mutation `late … + 1` fails it; reverted, passes. Note: one idle *reverb* bounce logged late 1 (not the golden song) — watch for flakiness.
    - [x] Test: CPU load produces the glitch warning — verify: passes, or BLOCKED with measured numbers if `late` doesn't detect dropouts
      - Verified 2026-12-01: 2× cores was too much (scsynth stopped answering /b_write, bounce errored); 1× cores busy: late 13–15 and 149–160/200 windows differ from the offline render → the warning fires on real dropouts. Mutation `late: 0` in Done fails it; reverted, passes.
    - Code review fixes (2× /code-review, 2026-12-01):
    - [x] Bounce start must not hold the sequencer lock while scsynth opens the file (Stop/MIDI/quit could hang up to ~6 s) — verify: new test (slow scsynth → `stop` not blocked) fails before / passes after; mutation kills it; `npm run test:all` green
      - Verified 2026-12-01: `bounce::start` takes `&Mutex<Option<Sequencer>>`, locks only for `stop()` / `play()`; `starting_a_bounce_does_not_hold_the_sequencer_while_the_file_opens` (silent fake server) failed with the lock held across `open_file`, passes after; mutation (guard held across `open_file`) fails it, reverted; `npm run test:all` exit 0 (91 TS, 22 Rust, clippy).
    - [x] Test harness: kill scsynth if the OSC connect fails (no orphan holding the audio device) — verify: code review of the guard + `npm run test:bounce` green
      - Verified 2026-12-01: `Server::boot` kills + waits the child before panicking on a connect error (after that, `Server`'s Drop cleans up); `npm run test:bounce` 5/5 ×3.
    - [x] Test harness: match `/done` by command, send `/notify`, `/d_loadDir`, `/b_allocRead` once (no resend) — verify: `npm run test:bounce` green 3× in a row
      - Verified 2026-12-01: `Server::send_once` sends once and waits for the `/done` or `/fail` naming that command; `npm run test:bounce` 5/5 in 3 consecutive runs (32–36 s each).
    - [x] Small fixes: CPU-load test window from the sample rate; reverb test length assertion; TailDetector docs say −72 dB ≈ RMS — verify: `npm run test:all` + `npm run test:bounce` green
      - Verified 2026-12-01: `npm run test:all` exit 0 (91 TS, 22 Rust, clippy); `npm run test:bounce` 5/5 (reverb last 0.5 s −69.4 dB; load: late 6, 67/200 windows off).
    - Noted, not fixed (pre-existing, unlikely): a failed bounce stops playback before the file opens; if `start_recorder`'s UDP send fails the WAV stays open.
    - [x] User listens to one bounce (reverb ending included) and confirms it sounds like playback — verify: user confirms
      - Verified 2026-12-01: user played `~/Desktop/rt-reverb.wav` and `rt-golden.wav` (realtime test bounces): "both sound fine".
- [x] `npm run build` runs `tsc` over test files that use `node:fs` / `node:path` / `__dirname` without `@types/node` → TS errors (pre-existing since c26e311; app code itself has 0 errors) — user chose 2026-12-01: add `@types/node` — verify: `npm run build` passes
  - Verified 2026-12-01: `@types/node@^24` (Node v24.22.1) + `"types": ["node"]` in tsconfig.json (TS 6 no longer loads @types automatically); before: TS2591/TS2304 errors in 2 test files; now `tsc` exit 0, `npm run build` exit 0, `npm test` 95/95.
- [ ] Tests for the realtime-bounce harness under slow/failing scsynth (gaps the code review found) — fast fake-server tests in `test:all`
  - [x] A stale `/done` for another command doesn't satisfy `send_once` — verify: test fails with the old "any /done" matching, passes now
    - Verified 2026-12-01: `harness_ignores_a_stale_done_for_another_command`; with the old matching: "took the stale /done /d_loadDir as the sample's reply after 657 µs"; restored, passes.
  - [x] A slow reply doesn't make `send_once` resend (one `/notify` only) — verify: test fails with the old 500 ms retrying `request`, passes now
    - Verified 2026-12-01: `harness_does_not_resend_while_waiting_for_a_slow_reply` (reply after 1.2 s); with the old `request`: "/notify sent 3 times"; restored, passes.
  - [x] A failed OSC connect leaves no scsynth running — verify: test (real child process, failing connect) fails without the kill, passes now
    - Verified 2026-12-01: `harness_leaves_no_process_behind_when_the_connect_fails` (`sleep 30` child); without the kill: "process … still running after a failed connect"; restored, passes. `npm run test:all` exit 0 (91 TS, 25 Rust, clippy); `npm run test:bounce` 5/5.
  - Review of these tests (/code-review, 2026-12-01):
  - [x] `send_once` for `/b_allocRead` also matches the bufnum (a duplicate `/done` for buffer 0 must not answer buffer 1) — verify: test fails before / passes after
    - Verified 2026-12-01: `harness_a_duplicate_done_for_another_buffer_is_not_the_reply` failed before ("took buffer 0's /done as buffer 1's after 407 µs"), passes after; mutation (bufnum not matched) fails it.
  - [x] `/synced` wait has one overall deadline (steady incoming messages must not keep it waiting forever) — verify: test fails before / passes after
    - Verified 2026-12-01: `harness_sync_wait_gives_up_although_other_messages_keep_coming` failed before ("waited 3.22 s"), passes after (0.31 s); the old code as mutation fails it again.
  - [x] Tests: server never answers → "no reply"; answers `/fail` → "failed" — verify: both pass; mutations (ignore /fail, no deadline) fail them
    - Verified 2026-12-01: both pass; /fail ignored → "unexpected panic: /notify: no reply" after 3 s; deadline ×10 → "gave up only after 3.0 s".
  - [x] Process test: check the child handle, not a raw PID (PID reuse); `#[cfg(unix)]`; module doc mentions the fast harness tests — verify: test fails without the kill, passes with it; `test:all` green
    - Verified 2026-12-01: `connect_or_kill(&mut Child, …)`, test checks `child.try_wait()`; without the kill: "child still running after a failed connect"; `npm run test:all` exit 0 (91 TS, 29 Rust, clippy).
  - [x] Fix flaky `bounce_rt_cpu_load_produces_the_glitch_warning` (user chose 2026-12-01: up to 3 loaded bounces; every damaged file (>1 % windows off the offline render) must have late > 0; no damaged run → fail as inconclusive) — verify: `test:bounce` green 3× in a row; mutation (`late: 0`) fails it
    - Verified 2026-12-01: retry design + load only while playing + lost-audio detection; `test:bounce` green 3× in a row (see sub-items).
    - Was BLOCKED: `bounce_rt_cpu_load_produces_the_glitch_warning` is flaky — in 2 of 4 runs the load caused no dropout (late 0 **and** 0/200 windows off the offline render); when the file was damaged (70/200 off) late was 6. The warning matches the file every time; the load just doesn't always glitch. Needs a decision on the test design.
    - BLOCKED 2026-12-01 by an app bug the retry test found: under load scsynth confirmed `/b_close` > 5 s late → bounce ended with Error "/b_close: no reply"; the file (closed later) was 8.4 s instead of 4.8 s. Fix plan approved 2026-12-01:
    - [x] `close_file` waits up to 30 s (`CLOSE_TIMEOUT`, renamed `REPLY_TIMEOUT` when the open waits got it too; parameter for tests) — verify: fake-server test (reply after 6 s → Ok) fails at 5 s / passes; silent server → Err; mutation (5 s) fails it
      - Verified 2026-12-01: `a_slow_server_closing_the_file_is_not_a_failure` failed with 5 s (`Err("/b_close: no reply")`), passes with 30 s; `a_server_that_never_closes_the_file_is_an_error` passes; mutation 30 → 5 s fails it again.
    - [x] `wav::trim(path, frames)` (truncate + rewrite RIFF/data sizes) — verify: unit tests on synthetic WAVs (longer → exact frames + sizes, shorter unchanged, extra chunk before data); mutation (no header rewrite) fails them
      - Verified 2026-12-01: new `engine/wav.rs` (`info`, `trim`); 3 of 4 tests failed against a no-op stub, all 4 pass; mutation (skip header rewrite) → "data chunk size 6000 vs 3600", fails.
    - [x] `watch` trims to the decided length after closing; realtime tests check the file is never longer than Done `seconds` (+30 ms), and shorter only with `late > 0` — verify: `test:bounce` green; mutation (no trim) fails a length check
      - Verified 2026-12-01: `watch_cuts_what_a_lagging_server_recorded_after_the_end` (20 s file → 16.05 s bounce); mutation (no trim) → "file 20.000 s, bounce 16.053 s"; realtime: every file = bounce − reported lost (±30 ms) in 3 green `test:bounce` runs.
      - Found 2026-12-01: under load the file can be *shorter* than wall time (3.76 s for a 4.91 s bounce, late 17: CoreAudio skipped callbacks, the recorder lost that time) → the check was "≈ seconds", now "≤ seconds; shorter only when flagged".
    - [x] `open_file` waits up to 30 s too (under load it failed with `/b_alloc`/`/b_write` no reply after 3 s) — verify: fake-server test (slow `/b_alloc` → Ok) fails at 3 s / passes; mutation fails it
      - Verified 2026-12-01: `a_slow_server_opening_the_file_is_not_a_failure` failed with 3 s ("/b_alloc: no reply"), passes with `REPLY_TIMEOUT` 30 s; mutation back to 3 s fails it. Lock test's fake now fails /b_alloc after 1 s (keeps `test:all` at 6 s); its mutation still fails it.
    - BLOCKED 2026-12-01: in 1 of 3 `test:bounce` runs the close bundle (`/n_free` recorder + `/b_close`) was never executed: no `/done` in 30 s and the file kept recording to 37.6 s until scsynth was shut down. Not lateness — the packet was lost or not processed; a longer timeout can't fix it. Other loaded runs: file length = bounce length exactly (5.000 / 9.851 s), so trim + 30 s waits work. Needs a decision: diagnose first and/or resend the close until confirmed.
      - Diagnosed 2026-12-01 (temporary probe, removed): under the test's load scsynth's audio thread stalls — no `/status` reply for 15 s, its clock falls ~20 s behind (`late 20.4`); the moment the load stops it answers at once and `/done /b_close` arrives. Nothing is lost. The 30 s failure was a test artifact: the busy threads only stop after `watch` returns, and `watch` waits for the close that can't happen while they run. App fixes (30 s waits + trim) stand; resending wouldn't help.
    - [x] Test fix: the CPU load runs only while the song plays (until `end_ms`), not while the file is finished — verify: `npm run test:bounce` green 3× in a row
      - Verified 2026-12-01: `Load::stop_at(end_ms)`; no more stalls; CPU-load test passed in 6 of 6 suites since (late 6–17, 41–184/200 windows off, always flagged).
      - 2026-12-01: `Load::stop_at(end_ms)`; the CPU-load test passed 3/3 (late 6–9, 41–82/200 windows off, file = bounce length ±5 ms, no stall). But `test:bounce` was not green 3×:
      - BLOCKED: a bounce **without** load (`first`, right after the load test) lost 0.24 s of audio with `late 0` (file 4.458 s for a 4.696 s bounce). The glitch warning only counts late OSC; skipped CoreAudio callbacks go unflagged. Proposed app fix (needs approval): after the trim, compare file length with the bounce time and warn on lost audio ("x ms of audio lost") in the Done toast.
      - Plan approved 2026-12-01:
    - [x] Rust: `Done.lost_seconds` = bounce time − file length after trim (0 below 30 ms) — verify: watch test on a short synthetic WAV fails with 0 / passes; equal-length → 0; mutations (always 0, no tolerance) fail them
      - Verified 2026-12-01: `watch_reports_audio_lost_to_skipped_callbacks` failed with the 0 stub ("lost 0.000 s, expected 2.054 s"), passes; mutations: always 0 → fails; no tolerance → equal-length test fails (−6 µs ≠ 0).
    - [x] Toast warns on lost audio ("x s of audio went missing …") — verify: `bounce.test.ts` cases (lost, none, lost + glitch); mutation (check dropped) fails
      - Verified 2026-12-01: 2 new tests failed first, pass now (18/18); text: "Bounced take.wav (1:15). Warning: 0.24 s of audio went missing (the computer was too busy): bounce again with fewer apps running."; mutation (check disabled) → 2 fail.
    - [x] Realtime: file length and `lost_seconds` agree on every bounce; no-load tests re-bounce (≤ 2 tries) when audio was lost — verify: `test:bounce` green
      - Verified 2026-12-01: `bounce_once` asserts file ≤ bounce + 30 ms and = bounce − lost ± 30 ms; `bounce_fixture` re-bounces a no-load take with lost audio once; load test accepts late or lost as the flag; a loaded take reported lost 0.406 s with file 4.551 s for a 4.96 s bounce (consistent).
    - [x] `npm run test:bounce` green 3× in a row
      - Verified 2026-12-01: `npm run test:bounce` 5/5 in 3 consecutive runs (32–34 s); `npm run test:all` exit 0 (93 TS, 38 Rust, clippy).
    - [ ] /code-review, then fix or note each finding, then commit — verify: findings handled (see below), gates green, commit made
      - /code-review 2026-12-01 found (all valid): (1) a close lag can hide lost audio (extra frames recorded after the end make up for frames lost mid-song); (2) `bounce_start` holds the `bounce` lock up to 60 s during the slow open → Cancel/UI blocked, no overlay yet; (3) clock drift: 30 ms fixed tolerance → false "audio went missing" on long bounces (100 ppm × 10 min = 60 ms); (4) a trim/measure error turns a good, closed WAV into Error; (5) tests `short.wav` name clash between bounce and wav tests (parallel race); (6) Cancel ignored for up to 30 s during the close wait; (7) a `fmt ` chunk < 16 bytes panics the bounce thread (slot never freed); (8, 9) TODO bookkeeping — fixed. User chose 2026-12-01: fix 3, 4, 5, 7 now; plan 1, 2, 6; commit after all, re-reviewed.
      - [x] (3) lost-audio tolerance grows with length (30 ms + 200 ppm) — verify: test (10 min bounce, 60 ms short → 0; 1 s short → 1 s) fails with the fixed 30 ms / passes; mutation fails it
        - Verified 2026-12-01: `reported_lost`, 30 ms + 200 ppm; `clock_drift_on_a_long_bounce_is_not_lost_audio` failed with the fixed 30 ms (0.06 reported), passes; mutation (0 ppm) fails it.
      - [x] (4) trim/measure error → Done (logged), not Error — verify: test (closed file that isn't a valid WAV → Done) fails before / passes; mutation fails it
        - Verified 2026-12-01: `a_file_that_cannot_be_measured_is_still_a_finished_bounce` failed (Error "not a WAV file"), passes; mutation (error passed through) fails it.
      - [x] (5) test WAVs get a unique path per call — verify: no shared names; `test:all` green
        - Verified 2026-12-01: `write_wav` / tests use `unique_dir()` (pid + counter); `npm run test:all` exit 0 (93 TS, 41 Rust, clippy).
      - [x] (7) `wav::info` rejects a `fmt ` chunk < 16 bytes with Err (no panic) — verify: test fails (panics) before / passes; mutation fails it
        - Verified 2026-12-01: `refuses_a_fmt_chunk_too_short_to_hold_the_format` panicked before (index out of bounds), passes; mutation (check off) panics again.
      - [x] Plan mode for (1), (2), (6)
        - Plan approved 2026-12-01: exact stop via timetagged close bundle; `bounce_start` returns at once (slow work on the bounce thread, overlay before start, "Preparing…"); cancel while opening/closing.
      - [x] (1) close bundle timetagged at `stop_at` = decision + 100 ms; `seconds` = stop_at − t0; cancel closes at once — verify: fake-server test (bundle timetag = stop_at ±1 ms, holds n_free REC/MON + b_close) fails before / passes; mutation (None) fails
        - Verified 2026-12-01: `the_recorder_stops_at_the_chosen_moment_in_one_block` failed (bundle "immediately"), passes; mutation (None) fails; realtime: all 5 files = bounce time ±5 ms incl. the loaded take.
      - [x] (6) `wait_done` honours cancel (poll 50 ms) while opening and closing; cancelled → buffer freed, file deleted, `Cancelled` — verify: fake-server tests (never answers b_alloc / b_close; cancel at 200 ms → Cancelled < 300 ms, no file) fail before / pass; mutation fails
        - Verified 2026-12-01: `cancel_while_closing_ends_at_once_and_leaves_no_file` and `cancel_while_opening_ends_at_once` took 30 s before, pass now (< 1 s, Cancelled, no file); mutation (flag ignored in `wait_done`) → 30 s again, fail.
      - [x] (2) `bounce_start` reserves the slot and returns at once; `bounce::start` runs on the bounce thread (errors → Error event); overlay opens before start; "Preparing…" while total = 0 — verify: Rust test (slow b_alloc: spawn returns < 50 ms, Error later); TS tests (overlay before start, failed start closes it); mutations fail
        - Verified 2026-12-01: `bounce::spawn` runs start + watch on the bounce thread; `Engine::bounce_start` reserves the slot, releases the lock, returns at once; `starting_a_bounce_returns_at_once_while_scsynth_is_slow` blocked 529 ms before, passes; mutation (start inline) fails. Frontend: overlay before start, `onStartFailed` closes it, "Preparing…" while total = 0 (`bounceStatusText`); TS tests failed first, pass (20/20); mutations (overlay after start, no Preparing) fail.
      - [x] Gates + live check: `test:all`, `test:bounce` 3×; user: overlay at once with "Preparing…", Cancel/Esc work while preparing / recording / ringing out — verify: outputs + user confirms
        - Verified 2026-12-01: `npm run test:all` exit 0 (95 TS, 45 Rust, clippy); `npm run test:bounce` 5/5 three times in a row; dev app: overlay with "Preparing…", normal bounce, Cancel and Esc — user: "all works"; dev log clean (`/done /b_write`, `/done /b_close`, no errors).
      - [x] /code-review again, then commit
        - Done 2026-12-01: re-review found 6 more (below); user chose to commit the verified work now and fix them next (reason they're left: separate, planned follow-up).
    - Re-review findings, to fix next (2026-12-01):
      - [ ] (1) Cancel during the close wait sends `/b_free` at once while the timetagged close (≤ 100 ms ahead) hasn't run → buffer freed under the running recorder; a quick new bounce could get its file closed by the stale close — plan with (3)
      - [ ] (3) Cancel while "Preparing…" with a slow scsynth: the file is deleted before the queued `/b_write` creates it → empty WAV left — plan with (1): show Cancelled at once, keep the slot reserved until scsynth confirms the close, then free + delete
      - [ ] (2) File ▸ Export during a running bounce: `onStarted` replaces the overlay, the rejected start closes it → running bounce has no overlay/Cancel (new today: overlay before start) — fix: block export while bouncing (or restore the previous overlay); test first
      - [ ] (4) `wav::info` accepts channels = 0 / bits < 8 / rate = 0 → `trim` wipes the audio — fix: reject; test first
      - [ ] (5) `wav::info` allocates the `fmt` length unchecked (up to 4 GB) — fix: cap / check against file size; test first
      - [ ] (6) `Engine::bounce_start`'s slot release on a failed start has no test — fix: testable helper + test + mutation
    - [x] CPU-load retry test green — verify: `npm run test:bounce` green 3× in a row
      - Verified 2026-12-01: same runs as above — `npm run test:bounce` 5/5 three times in a row.
  - [ ] CLAUDE.md: `/code-review` before every commit; slow/failing-condition test for changes touching threads, locks or OSC waits — verify: user reads the rule
- [ ] Instrument picker + full synth params in the Inspector; imported MIDI tracks can change instrument — verify: user switches a track's synth and hears it; params change the sound live
- [ ] Instrument presets, multi-sampled instruments (piano, strings), drum kits (several samples on one track) — verify: user loads a preset/kit and plays it from the keyboard
- [ ] Automation lanes per track (volume, pan, synth/FX params), drawn curves, record knob moves while playing — verify: drawn volume/cutoff curve is heard on playback; recorded moves play back
- [ ] Audio tracks: record from an input to WAV, waveform display, import audio files onto the timeline — verify: user records a voice/guitar take and it plays back in time
- [ ] Deeper MIDI editing: velocity lane, quantise existing notes, transpose, legato, note-length tools, CC editing — verify: each tool changes the notes as expected and is undoable
- [ ] Score view and list editor — verify: notes shown match the piano roll; edits in either view sync
- [ ] MIDI effects (arpeggiator, chord trigger) — verify: holding a chord arpeggiates live and on playback
- [ ] Arrangement: markers / arrangement track (Intro / Verse / Chorus), move sections — verify: dragging a section moves all its regions
- [ ] Tempo and time-signature changes within a song — verify: playback, ruler and MIDI export follow the changes
- [ ] Track folders / summing stacks; region loops; ⌥-drag copy; marquee select across tracks — verify: each works and is undoable
- [ ] Mixer: send/return buses (shared reverb), groups, sidechain, master limiter, pre/post-fader meters — verify: a send to a reverb bus is audible; limiter stops clipping
- [ ] MIDI learn (map controller knobs to params) and MIDI clock sync — verify: turning a hardware knob moves the mapped param; external gear follows tempo
- [ ] Spike: third-party plugins via the VSTPlugin SuperCollider extension (VST3 first) — load one free VST3 instrument and one effect on a track, open the plugin's editor window on macOS, save/restore its state in .sonicx; check stability (a plugin crash kills scsynth) and licensing (GPL / VST3 terms) — needs the bundled app (Phase 5) — verify: instrument + effect heard in the bundled app, editor opens, state survives save/reopen; findings written here
- [ ] Third-party plugin hosting (VST3) as instruments and in FX slots, plugin browser in the Library, state in .sonicx — after the spike; AU later (not supported by VSTPlugin, much harder) — verify: user plays a VST3 instrument through a VST3 effect, saves, reopens and it sounds the same

## Phase 9 — Beyond Logic (ideas, not planned yet — each needs a plan)
- [ ] Code regions: a region that is a Sonic Pi `live_loop` on the timeline, next to normal regions (generative / random patterns, `rrand`, `choose`) — verify: a code region plays in time and varies each pass
- [ ] Two-way code: edit the generated Sonic Pi code and the timeline updates (and vice versa; today `.rb` export is one-way) — verify: a code edit changes the regions; a region edit changes the code
- [ ] Live-coding performance mode: arrange in the DAW, then perform by changing code live — verify: user edits code while playing and hears the change on the next loop
- [ ] Highlight Sonic Pi's unusual synths/FX (tb303, prophet, dsaw, slicer, ixi_techno, krush) in the Library with ready-made presets — verify: user finds and uses them from the Library
- [ ] Cross-platform: Linux build (with Phase 5 packaging) — verify: AppImage launches and plays on Linux
