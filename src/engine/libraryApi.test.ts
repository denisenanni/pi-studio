import { afterEach, describe, expect, it } from "vitest";
import { tauri } from "../test/tauri";
import { deleteSample, importSample, librarySamples, refreshLibrary, renameSample, selectLibrarySample, subscribeLibrary } from "./libraryApi";
import { vi } from "vitest";

afterEach(() => tauri.reset());

const entry = { id: "user:abc", name: "Kick one", file_name: "Kick one.wav", bytes: 10, facts: null };

describe("the library commands", () => {
  it("import, rename and delete call their commands with the arguments the backend reads", async () => {
    tauri.handlers.sample_import = ({ path }) => ({ entry, existing: false, warnings: [], echoed: path });
    tauri.handlers.sample_rename = () => null;
    tauri.handlers.sample_delete = () => "Kick one";
    await importSample("/x/Kick one.wav");
    await renameSample("user:abc", "Kick two");
    expect(await deleteSample("user:abc")).toBe("Kick one");
    expect(tauri.callsTo("sample_import")[0]).toMatchObject({ path: "/x/Kick one.wav" });
    expect(tauri.callsTo("sample_rename")[0]).toMatchObject({ id: "user:abc", name: "Kick two" });
    expect(tauri.callsTo("sample_delete")[0]).toMatchObject({ id: "user:abc" });
  });

  it("a reply that is not a list is an error, and the old list stays", async () => {
    tauri.handlers.sample_list = () => [entry];
    await refreshLibrary();
    tauri.handlers.sample_list = () => undefined;
    expect(await refreshLibrary()).toMatch(/did not send its list/);
    expect(librarySamples()).toEqual([entry]);
  });

  it("a refresh keeps the list and tells the listeners; a failed read keeps the old list and says why", async () => {
    tauri.handlers.sample_list = () => [entry];
    const told = vi.fn();
    const off = subscribeLibrary(told);
    expect(await refreshLibrary()).toBeNull();
    expect(librarySamples()).toEqual([entry]);
    expect(told).toHaveBeenCalledTimes(1);
    tauri.handlers.sample_list = () => { throw new Error("index.json is from a newer build"); };
    expect(await refreshLibrary()).toMatch(/newer build/);
    expect(librarySamples()).toEqual([entry]);
    off();
  });

  it("selecting a sample tells the listeners", () => {
    const told = vi.fn();
    const off = subscribeLibrary(told);
    selectLibrarySample("user:abc");
    expect(told).toHaveBeenCalledTimes(1);
    off();
  });
});
