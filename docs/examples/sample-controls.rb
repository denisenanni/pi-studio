# Sample controls proof — exported from PiStudio
# 120 BPM · 4/4 · C major · 24 bars
# Each region runs in its own thread, starting at its position on the timeline (in beats).

use_bpm 120

# ── rate-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # rate-mono · bar 1
    sample :drum_heavy_kick, rate: 2
  end
end

# ── rate-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # rate-stereo · bar 2
    sleep 4
    sample :loop_amen, rate: 2
  end
end

# ── reverse-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # reverse-mono · bar 3
    sleep 8
    sample :drum_heavy_kick, rate: -1
  end
end

# ── reverse-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # reverse-stereo · bar 4
    sleep 12
    sample :loop_amen, rate: -1
  end
end

# ── rpitch-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # rpitch-mono · bar 5
    sleep 16
    sample :drum_heavy_kick, rpitch: 5
  end
end

# ── rpitch-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # rpitch-stereo · bar 6
    sleep 20
    sample :loop_amen, rpitch: 5
  end
end

# ── stretch-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # stretch-mono · bar 7
    sleep 24
    sample :drum_heavy_kick, beat_stretch: 4
  end
end

# ── stretch-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # stretch-stereo · bar 8
    sleep 28
    sample :loop_amen, beat_stretch: 4
  end
end

# ── stretch-pitch-reverse-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # stretch-pitch-reverse-mono · bar 9
    sleep 32
    sample :drum_heavy_kick, rate: -0.5, rpitch: -5, beat_stretch: 4
  end
end

# ── stretch-pitch-reverse-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # stretch-pitch-reverse-stereo · bar 10
    sleep 36
    sample :loop_amen, rate: -0.5, rpitch: -5, beat_stretch: 4
  end
end

# ── envelope-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # envelope-mono · bar 11
    sleep 40
    sample :drum_heavy_kick, attack: 0.5, decay: 0.25, sustain: 1, release: 0.25
  end
end

# ── envelope-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # envelope-stereo · bar 12
    sleep 44
    sample :loop_amen, attack: 0.5, decay: 0.25, sustain: 1, release: 0.25
  end
end

# ── lpf-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # lpf-mono · bar 13
    sleep 48
    sample :drum_heavy_kick, lpf: 90
  end
end

# ── lpf-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # lpf-stereo · bar 14
    sleep 52
    sample :loop_amen, lpf: 90
  end
end

# ── hpf-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # hpf-mono · bar 15
    sleep 56
    sample :drum_heavy_kick, hpf: 40
  end
end

# ── hpf-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # hpf-stereo · bar 16
    sleep 60
    sample :loop_amen, hpf: 40
  end
end

# ── window-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-mono · bar 17
    sleep 64
    sample :drum_heavy_kick, start: 0.25, finish: 0.75
  end
end

# ── window-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-stereo · bar 18
    sleep 68
    sample :loop_amen, start: 0.25, finish: 0.75
  end
end

# ── window-envelope-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-envelope-mono · bar 19
    sleep 72
    sample :drum_heavy_kick, start: 0.25, finish: 0.75, attack: 0.25, release: 0.25
  end
end

# ── window-envelope-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-envelope-stereo · bar 20
    sleep 76
    sample :loop_amen, start: 0.25, finish: 0.75, attack: 0.25, release: 0.25
  end
end

# ── window-filter-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-filter-mono · bar 21
    sleep 80
    sample :drum_heavy_kick, start: 0.25, finish: 0.75, lpf: 90
  end
end

# ── window-filter-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-filter-stereo · bar 22
    sleep 84
    sample :loop_amen, start: 0.25, finish: 0.75, lpf: 90
  end
end

# ── window-reverse-mono (sample :drum_heavy_kick) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-reverse-mono · bar 23
    sleep 88
    sample :drum_heavy_kick, start: 0.25, finish: 0.75, rate: -1
  end
end

# ── window-reverse-stereo (sample :loop_amen) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # window-reverse-stereo · bar 24
    sleep 92
    sample :loop_amen, start: 0.25, finish: 0.75, rate: -1
  end
end
