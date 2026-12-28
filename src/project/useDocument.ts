// The song as a document: file path, unsaved state, menu commands (New / Open / Save / Save As /
// Open Recent / Import & Export), the "Save changes?" prompt on New / Open / close / quit,
// window title, reopening the last song on launch, and autosave for crash recovery.

import { capList } from "./noticeList";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message, open, save } from "@tauri-apps/plugin-dialog";
import { LAUNCHED_KEY, type Action } from "./store";
import type { Project } from "./types";
import { FILE_EXT, launchSongAction, makeEmptyProject, openRefusal, parseProject, serializeProject, songNameFromPath, withSongExt } from "./projectFile";
import { createOpenRequests, type OpenRequests } from "./openRequests";
import { restartWithMessages } from "../engine/restart";
import { exportMidi, importMidi } from "./midiFile";
import { bounceBusy, bounceNotices, bounceStart, transportStop } from "../engine/transport";
import { freeUserSamples, hasUserSamples, samplePath } from "../engine/userSamples";
import { confirmContinue } from "./warnings";
import { appAsk, askDialog } from "../ui/dialogs";
import { deleteSample, importSample, librarySamples, refreshLibrary, renameSample, selectLibrarySample, type LibrarySample } from "../engine/libraryApi";
import { forgetUserSample } from "../engine/userSamples";
import { stopLibraryPreview } from "../engine/preview";
import { confirmAndDelete, openSongName, refreshSampleNames, songsUsing } from "./libraryActions";
import { AUDIO_EXTENSIONS, importErrorText } from "./importText";
import { relinkAction } from "./relink";
import { exportRbFlow, exportWithWarning } from "./exportFlows";
import { randomTable } from "../code/randomTable";
import { flushPendingEdits } from "./pendingEdits";
import { exportAudio as runExportAudio } from "./bounce";

const RECENT_KEY = "sx-recent";
const LAST_KEY = "sx-last-file";
const MAX_RECENT = 10;
const AUTOSAVE_MS = 30_000;
/** How long a queued autosave step may wait for the backend: a write that never answers must not hold back the next clear. */
const AUTOSAVE_WAIT_MS = 5_000;

/** Resolves with the result when `p` settles, or with undefined after `ms`, or on failure. */
function settleWithin<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => { window.clearTimeout(timer); resolve(v); },
      () => { window.clearTimeout(timer); resolve(undefined); },
    );
  });
}

type Autosave = { path: string | null; savedAt: string; file: string };

function readRecent(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
}
function writeLocal(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* ignore */ }
}

export function useDocument(opts: {
  project: Project;
  dispatch: (a: Action) => void;
  onMessage: (text: string, error?: boolean) => void;
  /** Edit-menu commands handled by the app (undo / redo / select all). */
  onEditCommand: (id: "undo" | "redo" | "select-all") => void;
  /** Called right before another song replaces this one (stop playback / recording). */
  onBeforeLoad?: () => void;
  /** Called right before a bounce starts (stop playback / recording); then once it's running. */
  onBeforeBounce?: () => void;
  /** Called right before the audio engine restarts (playback back to bar 1). */
  onBeforeRestart?: () => void;
  onBounceStarted?: (fileName: string) => void;
  /** The bounce could not be started after all: close the overlay again. */
  onBounceStartFailed?: () => void;
  /** A bounce is running (overlay up). */
  isBouncing?: () => boolean;
}) {
  const { project } = opts;
  const live = useRef(opts);
  live.current = opts;

  const [path, setPath] = useState<string | null>(null);
  const pathRef = useRef<string | null>(null);
  // Counts the songs loaded (New, Open, Import MIDI): a background action checks it to see the song it began in is still open.
  const songSeqRef = useRef(0);
  pathRef.current = path;
  // The project object as last saved/opened. Edits create new objects, and undoing back to it
  // returns the very same object, so "unsaved" is simply `project !== saved`.
  const savedRef = useRef<Project>(project);
  const markSavedNext = useRef(false); // after a save that renamed the song, adopt the renamed object
  const [, force] = useState(0);
  const dirty = project !== savedRef.current;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [recent, setRecent] = useState<string[]>(readRecent);

  useEffect(() => {
    if (markSavedNext.current) { savedRef.current = project; markSavedNext.current = false; force((n) => n + 1); }
  }, [project]);

  // Window title: "● Song — PiStudio" while unsaved.
  useEffect(() => {
    void getCurrentWindow().setTitle(`${dirty ? "● " : ""}${project.name} — PiStudio`).catch(() => {});
  }, [dirty, project.name]);

  // Open Recent menu.
  const pushRecent = useCallback((p: string | null, remove = false) => {
    setRecent((cur) => {
      const next = p === null ? [] : remove ? cur.filter((x) => x !== p) : [p, ...cur.filter((x) => x !== p)].slice(0, MAX_RECENT);
      writeLocal(RECENT_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  useEffect(() => { invoke("set_recent_menu", { paths: recent }).catch(() => {}); }, [recent]);

  // Autosave writes and clears go out one at a time, in the order they were asked: a clear never overtakes a write
  // that was already sent. A write that lands after a clear was asked for is cleared again, so it cannot bring the
  // old song back at the next start.
  const autosaveTail = useRef<Promise<unknown>>(Promise.resolve());
  const clearCount = useRef(0);
  const queueAutosave = useCallback((cmd: string, args?: Record<string, unknown>): Promise<void> => {
    if (cmd === "autosave_clear") clearCount.current += 1;
    const gen = clearCount.current;
    const step = autosaveTail.current.then(() => {
      const raw = invoke(cmd, args);
      if (cmd === "autosave_write") {
        raw.then(() => undefined, () => undefined).then(() => {
          if (clearCount.current !== gen) void queueAutosave("autosave_clear");
        });
      }
      return settleWithin(raw, AUTOSAVE_WAIT_MS);
    });
    const next = step.then(() => undefined, () => undefined);
    autosaveTail.current = next;
    return next;
  }, []);

  const loadProject = useCallback((opened: Project, filePath: string | null) => {
    songSeqRef.current += 1;
    live.current.onBeforeLoad?.();
    // Names of imported samples follow the library; this is part of the song as opened, so it is not a change.
    const p = refreshSampleNames(opened, librarySamples());
    // The song closes (New, Open, Import MIDI): nothing may still play its user samples, which are freed.
    if (hasUserSamples()) {
      transportStop();
      void freeUserSamples();
    }
    savedRef.current = p;
    setPath(filePath);
    writeLocal(LAST_KEY, filePath);
    live.current.dispatch({ type: "load", project: p });
    if (filePath) pushRecent(filePath);
  }, [pushRecent]);

  // ── Saving ────────────────────────────────────────────────────────────────

  const writeTo = useCallback(async (filePath: string): Promise<boolean> => {
    flushPendingEdits();   // what is typed is in the song before it is written
    const proj = live.current.project;
    const name = songNameFromPath(filePath);
    try {
      await invoke("save_text_file", { path: filePath, contents: serializeProject({ ...proj, name }) });
    } catch (err) {
      live.current.onMessage(`Couldn't save: ${String(err)}`, true);
      return false;
    }
    setPath(filePath);
    writeLocal(LAST_KEY, filePath);
    pushRecent(filePath);
    if (proj.name !== name) { markSavedNext.current = true; live.current.dispatch({ type: "setName", name }); }
    else { savedRef.current = proj; force((n) => n + 1); }
    void queueAutosave("autosave_clear");
    live.current.onMessage(`Saved ${name}.${FILE_EXT}`);
    return true;
  }, [pushRecent]);

  const saveAs = useCallback(async (): Promise<boolean> => {
    const target = await save({
      title: "Save Song",
      defaultPath: `${live.current.project.name || "Untitled"}.${FILE_EXT}`,
      filters: [{ name: "PiStudio Song", extensions: [FILE_EXT] }],
    });
    if (!target) return false;
    return writeTo(withSongExt(target));
  }, [writeTo]);

  const saveSong = useCallback(async (): Promise<boolean> => (pathRef.current ? writeTo(pathRef.current) : saveAs()), [writeTo, saveAs]);

  /** If there are unsaved changes, ask. Returns false when the user cancels. */
  const confirmDiscard = useCallback(async (): Promise<boolean> => {
    flushPendingEdits();   // typed text counts as a change: it is in the project before the check
    if (!dirtyRef.current) return true;
    const answer = await message(`Do you want to save the changes you made to “${live.current.project.name}”?`, {
      title: "PiStudio",
      kind: "warning",
      buttons: { yes: "Save", no: "Don't Save", cancel: "Cancel" },
    });
    if (answer === "Save" || answer === "Yes") return saveSong();
    if (answer === "Don't Save" || answer === "No") return true;
    return false;
  }, [saveSong]);

  // ── Opening ───────────────────────────────────────────────────────────────

  /** Why the last openPath failed (for the launch's notice). */
  const lastOpenError = useRef("");
  const openPath = useCallback(async (filePath: string, quiet = false): Promise<boolean> => {
    try {
      lastOpenError.current = "";
      const refusal = openRefusal(filePath);
      if (refusal) throw new Error(refusal);
      const text = await invoke<string>("read_text_file", { path: filePath });
      const p = parseProject(text);
      loadProject({ ...p, name: songNameFromPath(filePath) }, filePath);
      void queueAutosave("autosave_clear");   // the song it replaced is gone (Don't Save), so no recovery copy of it
      return true;
    } catch (err) {
      lastOpenError.current = String(err).replace(/^Error: /, "");
      if (!quiet) live.current.onMessage(lastOpenError.current, true);
      pushRecent(filePath, true);
      return false;
    }
  }, [loadProject, pushRecent]);

  const openDialog = useCallback(async () => {
    if (!(await confirmDiscard())) return;
    const picked = await open({ title: "Open Song", multiple: false, filters: [{ name: "PiStudio Song", extensions: [FILE_EXT] }] });
    if (typeof picked === "string") await openPath(picked);
  }, [confirmDiscard, openPath]);

  const newSong = useCallback(async () => {
    if (!(await confirmDiscard())) return;
    loadProject(makeEmptyProject(), null);
    void queueAutosave("autosave_clear");
  }, [confirmDiscard, loadProject]);

  // ── Export / import ───────────────────────────────────────────────────────

  const baseName = () => (live.current.project.name.replace(/[^\w\- ]+/g, "").trim() || "song");

  const exportCode = useCallback(() => {
    flushPendingEdits();
    return exportRbFlow({
      project: live.current.project,
      table: randomTable.current,
      ask: appAsk,
      samplePaths: async (ids) => {
        const out = new Map<string, string | null>();
        for (const id of ids) out.set(id, await samplePath(id).catch(() => null));
        return out;
      },
      pickPath: () => save({ title: "Export as Sonic Pi Code", defaultPath: `${baseName()}.rb`, filters: [{ name: "Sonic Pi code", extensions: ["rb"] }] }),
      write: (target, text) => invoke("save_text_file", { path: target, contents: text }),
      onMessage: (text, error) => live.current.onMessage(text, error),
    });
  }, []);

  const exportMid = useCallback(() => { flushPendingEdits(); return exportWithWarning({
    project: live.current.project,
    ask: appAsk,
    title: "Export as MIDI File",
    sentence: (n) => (n === 1 ? "The MIDI export does not include this code region" : "The MIDI export does not include these code regions"),
    pickPath: () => save({ title: "Export as MIDI File", defaultPath: `${baseName()}.mid`, filters: [{ name: "MIDI file", extensions: ["mid"] }] }),
    write: (target) => invoke("save_binary_file", { path: target, bytes: Array.from(exportMidi(live.current.project)) }),
    onMessage: (text, error) => live.current.onMessage(text, error),
  }); }, []);

  /** File ▸ Export ▸ Song as Audio File: realtime bounce of the cycle range, else bar 1 → last region. */
  const exportAudio = useCallback(() => { flushPendingEdits(); return runExportAudio({
    project: live.current.project,
    currentProject: () => live.current.project,
    busyReason: async () => {
      if (live.current.isBouncing?.()) return "A bounce is already running: wait for it to finish or cancel it first";
      const why = await bounceBusy(); // e.g. a cancelled bounce still closing its file
      return why && why[0].toUpperCase() + why.slice(1);
    },
    pickPath: () => save({ title: "Bounce Song", defaultPath: `${baseName()}.wav`, filters: [{ name: "WAV audio", extensions: ["wav"] }] }),
    beforeBounce: () => live.current.onBeforeBounce?.(),
    codeNotices: bounceNotices,
    confirmNotices: (notices) => confirmContinue(appAsk, "Bounce Song", `These code regions will not play in full:\n\n${capList(notices).join("\n")}\n\nBounce anyway?`),
    start: bounceStart,
    onStarted: (name) => live.current.onBounceStarted?.(name),
    onStartFailed: () => live.current.onBounceStartFailed?.(),
    onMessage: (text, error) => live.current.onMessage(text, error),
  }); }, []);

  /** Import a .mid as a new, unsaved song named after the file (like opening it in Logic). */
  const importMid = useCallback(async () => {
    if (!(await confirmDiscard())) return;
    const picked = await open({ title: "Import MIDI File", multiple: false, filters: [{ name: "MIDI file", extensions: ["mid", "midi"] }] });
    if (typeof picked !== "string") return;
    try {
      const bytes = new Uint8Array(await invoke<ArrayBuffer>("read_binary_file", { path: picked }));
      const fileName = picked.split("/").pop() ?? "MIDI";
      const base: Project = { ...makeEmptyProject(), tracks: [] };
      const r = importMidi(bytes, base, fileName);
      const end = Math.max(0, ...r.regions.map((g) => g.startBar + g.lengthBars));
      const song: Project = {
        ...base,
        name: fileName.replace(/\.[^.]+$/, "") || "Untitled",
        ...(r.bpm ? { bpm: r.bpm } : {}),
        ...(r.timeSignature ? { timeSignature: r.timeSignature } : {}),
        tracks: r.tracks,
        regions: r.regions,
        lengthBars: Math.max(base.lengthBars, Math.ceil(end / 8) * 8),
      };
      loadProject(song, null); // clean until edited: the .mid is still on disk, nothing to lose
      void queueAutosave("autosave_clear");
      live.current.onMessage(`Imported ${r.noteCount} notes on ${r.tracks.length} track${r.tracks.length === 1 ? "" : "s"} from ${fileName}`);
    } catch (err) {
      live.current.onMessage(`Import failed: ${String(err).replace(/^Error: /, "")}`, true);
    }
  }, [confirmDiscard, loadProject]);

  // ── Quit ──────────────────────────────────────────────────────────────────

  const quitting = useRef(false);
  const requestQuit = useCallback(async () => {
    if (quitting.current) return;
    quitting.current = true;
    try {
      if (await confirmDiscard()) {
        await queueAutosave("autosave_clear");
        await invoke("app_exit");
      }
    } finally {
      quitting.current = false;
    }
  }, [confirmDiscard]);

  // ── Menu + window events ──────────────────────────────────────────────────

  const restartEngineNow = async () => {
    await restartWithMessages(live.current.project, (text, error) => live.current.onMessage(text, error),
      { beforeRestart: () => live.current.onBeforeRestart?.() });
  };
  const handlers = useRef<Record<string, () => void>>({});
  handlers.current = {
    new: () => void newSong(),
    open: () => void openDialog(),
    save: () => void saveSong(),
    "save-as": () => void saveAs(),
    "import-mid": () => void importMid(),
    "import-audio": () => void importSamples(),
    "export-rb": () => void exportCode(),
    "export-mid": () => void exportMid(),
    "export-wav": () => void exportAudio(),
    close: () => void requestQuit(),
    quit: () => void requestQuit(),
    "recent-clear": () => pushRecent(null),
    "restart-engine": () => void restartEngineNow(),
    undo: () => live.current.onEditCommand("undo"),
    redo: () => live.current.onEditCommand("redo"),
    "select-all": () => live.current.onEditCommand("select-all"),
  };

  useEffect(() => {
    const unMenu = listen<string>("menu", (e) => {
      const id = e.payload;
      if (id.startsWith("recent:")) {
        const p = readRecent()[Number(id.slice(7))];
        if (p) void (async () => { if (await confirmDiscardRef.current()) await openPath(p); })();
        return;
      }
      handlers.current[id]?.();
    });
    const unClose = listen("app://close-requested", () => {
      void invoke("close_ack");
      void requestQuitRef.current();
    });
    // Finder double-click while running (or during launch): see openRequests.ts.
    const unOpen = listen("app://open-files", () => {
      void openRequestsRef.current?.request();
    });
    return () => { unMenu.then((f) => f()); unClose.then((f) => f()); unOpen.then((f) => f()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const confirmDiscardRef = useRef(confirmDiscard);
  confirmDiscardRef.current = confirmDiscard;
  const requestQuitRef = useRef(requestQuit);
  requestQuitRef.current = requestQuit;
  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;

  // Finder songs: one shared queue for launch and the running app (see openRequests.ts).
  const openRequestsRef = useRef<OpenRequests | null>(null);
  if (openRequestsRef.current === null) {
    openRequestsRef.current = createOpenRequests(
      () => invoke<string[]>("take_pending_opens"),
      async (path, skipped) => {
        if (skipped > 0) {
          live.current.onMessage(`Only one song opens at a time: opened “${songNameFromPath(path)}”. ${skipped} other file${skipped === 1 ? "" : "s"} not opened.`);
        }
        // A cancelled discard keeps the current song: the launch is handled, so the last song does not replace it.
        if (!(await confirmDiscardRef.current())) return true;
        return await openPathRef.current(path);
      },
    );
  }

  // ── Launch: recover a crashed session, else reopen the last song ─────────

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const requests = openRequestsRef.current!;
      // Counted as a launch from here on, whatever it shows (a restored recovery included).
      let firstLaunch = true;
      try { firstLaunch = localStorage.getItem(LAUNCHED_KEY) === null; localStorage.setItem(LAUNCHED_KEY, "1"); } catch { /* ignore */ }
      let restored = false;
      const raw = await invoke<string | null>("autosave_read").catch(() => null);
      if (raw) {
        try {
          const a = JSON.parse(raw) as Autosave;
          const p = parseProject(a.file);
          const when = new Date(a.savedAt).toLocaleString();
          const answer = await message(
            `PiStudio didn't close properly. Restore your unsaved changes to “${p.name}” from ${when}?`,
            { title: "PiStudio", kind: "warning", buttons: { ok: "Restore", cancel: "Discard" } },
          );
          if (answer === "Restore" || answer === "Ok") {
            loadProject(p, a.path);
            savedRef.current = makeEmptyProject(); // not saved yet → shows as unsaved
            force((n) => n + 1);
            restored = true;
          }
        } catch { /* unreadable autosave: ignore */ }
        if (!restored) await queueAutosave("autosave_clear");
      }
      // A file from Finder wins over the last song; after a restore it asks before replacing the restored song.
      if (restored) {
        await requests.finishLaunch();
        return;
      }
      let last: string | null = null;
      try { last = localStorage.getItem(LAST_KEY); } catch { /* ignore */ }
      if (await requests.finishLaunch()) return;
      const action = launchSongAction(last);
      if (action === "forget") {
        try { localStorage.removeItem(LAST_KEY); } catch { /* ignore */ }
      } else if (action === "open") {
        if (await openPath(last!, true)) return;
        const why = lastOpenError.current;
        loadProject(makeEmptyProject(), null);
        // The pointer stays whatever the reason: a drive that is not mounted yet, or a file put back, opens next time.
        writeLocal(LAST_KEY, last);
        if (/no such file|os error 2/i.test(why)) {
          live.current.onMessage("The last song couldn't be found, so PiStudio starts with an empty song.");
        } else {
          live.current.onMessage(`The last song couldn't be opened (${why}), so PiStudio starts with an empty song.`);
        }
        return;
      }
      // Nothing to reopen: an empty song, except on the first launch, which shows the demo.
      if (!firstLaunch) loadProject(makeEmptyProject(), null);
    })();
  }, [loadProject, openPath]);

  // Autosave while there are unsaved changes.
  useEffect(() => {
    const id = window.setInterval(() => {
      flushPendingEdits();   // typed text is in the recovery file too
      if (!dirtyRef.current) return;
      const a: Autosave = { path: pathRef.current, savedAt: new Date().toISOString(), file: serializeProject(live.current.project) };
      void queueAutosave("autosave_write", { contents: JSON.stringify(a) });
    }, AUTOSAVE_MS);
    return () => window.clearInterval(id);
  }, []);

  // ---- My samples (the library): import from the File menu, rename and delete from the Library ----

  const readSong = async (songPath: string): Promise<Project> => {
    const bytes = new Uint8Array(await invoke<ArrayBuffer>("read_binary_file", { path: songPath }));
    return parseProject(new TextDecoder().decode(bytes));
  };

  async function importSamples() {
    const picked = await open({
      title: "Import Audio File",
      multiple: true,
      filters: [{ name: "Audio file", extensions: [...AUDIO_EXTENSIONS] }],
    });
    const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
    await importPaths(paths);
  }

  /** Which song is open: changes each time a song is loaded (see loadProject). */
  const songNow = () => songSeqRef.current;

  /** "Locate file…" for a missing sample: picks a file, imports it through the normal path, and points every track that
   *  played the missing sample at it, as one undo step. */
  async function locateSample(from: string) {
    const song = songSeqRef.current;
    const picked = await open({ title: "Locate Sample", multiple: false, filters: [{ name: "Audio file", extensions: [...AUDIO_EXTENSIONS] }] });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    const [entry] = await importPaths([path]);
    if (!entry) return;
    // Another song was opened meanwhile: the sample stays in My samples, but no track of that song changes.
    if (songSeqRef.current !== song) {
      live.current.onMessage("The sample is in My samples. No track changed: another song is open.");
      return;
    }
    const action = relinkAction(from, entry);
    if (action) live.current.dispatch(action);
    else live.current.onMessage("That file is already the sample this song uses.");
  }

  /** Imports files into the library (the menu, or files dropped from Finder). Returns one entry per path, in order:
   *  the sample (imported or already there), or null for a file that failed; the failure says why, the others still go in. */
  async function importPaths(paths: string[]): Promise<(LibrarySample | null)[]> {
    const done: (LibrarySample | null)[] = [];
    for (const p of paths) {
      try {
        const r = await importSample(p);
        selectLibrarySample(r.entry.id);
        done.push(r.entry);
        live.current.onMessage(r.existing ? `${r.entry.name} is already in My samples. It is selected.` : `Imported ${r.entry.name}.`);
        for (const w of r.warnings) live.current.onMessage(w, true);
      } catch (e) {
        done.push(null);
        live.current.onMessage(importErrorText(p, e), true);
      }
    }
    if (paths.length) {
      const err = await refreshLibrary();
      if (err) live.current.onMessage(err, true);
    }
    return done;
  }

  /** Renames the sample in the library, and in the open song when it plays it. Songs closed keep their old name. */
  async function renameLibrarySample(id: string, name: string) {
    const clean = name.trim();
    if (!clean) return;
    try {
      await renameSample(id, clean);
    } catch (e) {
      live.current.onMessage(`Could not rename: ${String(e)}`, true);
      return;
    }
    const fileName = librarySamples().find((s) => s.id === id)?.file_name ?? "";
    live.current.dispatch({ type: "renameSample", id, name: clean, fileName });
    const err = await refreshLibrary();
    if (err) live.current.onMessage(err, true);
  }

  async function deleteLibrarySample(id: string, name: string) {
    await confirmAndDelete(id, name, {
      usage: () => songsUsing(id, { name: openSongName(path, live.current.project), project: live.current.project, path }, recent, readSong),
      ask: askDialog,
      stopHits: () => transportStop(),
      deleteSample: async (x) => { stopLibraryPreview(); return deleteSample(x); },
      forget: forgetUserSample,
      refresh: refreshLibrary,
      message: (t, e) => live.current.onMessage(t, e),
    });
  }

  return { path, dirty, saveSong, newSong, openDialog, exportCode, exportMid, importMid, importSamples, importPaths, locateSample, songNow, renameLibrarySample, deleteLibrarySample };
}
