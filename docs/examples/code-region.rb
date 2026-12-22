# Code region example — exported from PiStudio
# 120 BPM · 4/4 · C minor_pentatonic · 4 bars
# Each region runs in its own thread, starting at its position on the timeline (in beats).

use_bpm 120

# ── Lead (synth :prophet) ──
with_fx :pan, pan: 0, amp: 0.5012 do # -6 dB
  in_thread do # Random lead · bars 1–4
    use_synth :prophet
    use_random_seed 4242
    4.times do
      4.times do
        play rrand_i(60, 72), release: 0.4, amp: 0.8
        sleep 0.5
        play rrand_i(48, 60), release: 0.2
        sleep 0.5
      end
    end
  end
end
