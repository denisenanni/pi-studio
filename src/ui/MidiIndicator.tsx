// Control-bar MIDI indicator: flashes on incoming notes, shows the input, lets you pick one.

import { useEffect, useRef, useState } from "react";
import { midiDevices, midiSelect, onMidi, onMidiDevices, type MidiDevice } from "../engine/midi";

const STORAGE_KEY = "sx-midi-input";

export function MidiIndicator({ engineReady }: { engineReady: boolean }) {
  const [devices, setDevices] = useState<MidiDevice[]>([]);
  const [selected, setSelected] = useState<string>(() => {
    try { return localStorage.getItem(STORAGE_KEY) ?? ""; } catch { return ""; }
  });
  const [lit, setLit] = useState(false);
  const timer = useRef(0);

  useEffect(() => {
    if (!engineReady) return;
    void midiDevices().then(setDevices);
    midiSelect(selected || null);
    const offDev = onMidiDevices(setDevices);
    const offMidi = onMidi((e) => {
      if (e.kind !== "on" && e.kind !== "cc" && e.kind !== "bend") return;
      setLit(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setLit(false), 120);
    });
    // Clear the pending flash too: a timer left running fires after the component (and window) is gone.
    return () => { offDev(); offMidi(); window.clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineReady]);

  const connected = devices.filter((d) => d.connected);
  const label = connected.length === 0 ? "No MIDI" : connected.length === 1 ? connected[0].name : `${connected.length} MIDI inputs`;

  return (
    <label className="sx-midi" title="MIDI input — notes play the armed (or selected) track">
      <span className={`sx-midi-dot ${lit ? "lit" : ""} ${connected.length ? "on" : ""}`} />
      <span className="sx-midi-label">{label}</span>
      <select
        className="sx-midi-select"
        value={selected}
        onChange={(e) => {
          const id = e.target.value;
          setSelected(id);
          try { localStorage.setItem(STORAGE_KEY, id); } catch { /* ignore */ }
          midiSelect(id || null);
        }}
      >
        <option value="">All MIDI inputs</option>
        {devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    </label>
  );
}
