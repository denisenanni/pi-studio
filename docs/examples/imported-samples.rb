# Imported samples proof — exported from PiStudio
# 120 BPM · 4/4 · C major · 12 bars
# Each region runs in its own thread, starting at its position on the timeline (in beats).
# Some sample lines play files on this Mac (their full paths are below): this song only runs on this Mac.

use_bpm 120

# ── plain-mono (sample Mono tone) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # plain-mono · bar 1
    sample '/Users/me/Desktop/pistudio-test/Mono tone.wav'
  end
end

# ── plain-stereo (sample Caffè loop) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # plain-stereo · bar 2
    sleep 4
    sample '/Users/me/Desktop/pistudio-test/Caffè loop.wav'
  end
end

# ── pitch-mono (sample Mono tone) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # pitch-mono · bar 3
    sleep 8
    sample '/Users/me/Desktop/pistudio-test/Mono tone.wav', rpitch: 5
  end
end

# ── pitch-stereo (sample Caffè loop) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # pitch-stereo · bar 4
    sleep 12
    sample '/Users/me/Desktop/pistudio-test/Caffè loop.wav', rpitch: 5
  end
end

# ── reverse-window-mono (sample Mono tone) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # reverse-window-mono · bar 5
    sleep 16
    sample '/Users/me/Desktop/pistudio-test/Mono tone.wav', start: 0.25, finish: 0.75, rate: -1
  end
end

# ── reverse-window-stereo (sample Caffè loop) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # reverse-window-stereo · bar 6
    sleep 20
    sample '/Users/me/Desktop/pistudio-test/Caffè loop.wav', start: 0.25, finish: 0.75, rate: -1
  end
end

# ── stretch-mono (sample Mono tone) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # stretch-mono · bars 7–8
    sleep 24
    sample '/Users/me/Desktop/pistudio-test/Mono tone.wav', beat_stretch: 8
  end
end

# ── stretch-stereo (sample Caffè loop) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # stretch-stereo · bars 9–10
    sleep 32
    sample '/Users/me/Desktop/pistudio-test/Caffè loop.wav', beat_stretch: 8
  end
end

# ── envelope-mono (sample Mono tone) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # envelope-mono · bar 11
    sleep 40
    sample '/Users/me/Desktop/pistudio-test/Mono tone.wav', attack: 0.5, decay: 0.25, sustain: 1, release: 0.25
  end
end

# ── envelope-stereo (sample Caffè loop) ──
with_fx :pan, pan: 0, amp: 1 do # 0 dB
  in_thread do # envelope-stereo · bar 12
    sleep 44
    sample '/Users/me/Desktop/pistudio-test/Caffè loop.wav', attack: 0.5, decay: 0.25, sustain: 1, release: 0.25
  end
end
