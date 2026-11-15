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

## Phase 8 — Biggest gaps vs Logic (ideas, not planned yet — each needs a plan)
- [ ] Bounce / export song to audio (WAV, then MP3) via scsynth disk recording — verify: exported file plays in QuickTime and matches the song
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
