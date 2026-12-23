# Theory example: scale, chord, chord_degree, chord_invert, degree, spread, knit, one_in, choose, ring and tick,
# each and map, play with a chord, play_chord, pitch:, duration:, play_pattern_timed.
# The same four passes are a code region in docs/examples/theory.pistudio (seed 2026, one bar a pass).
# Run it once in Sonic Pi 4.6.0 and keep the log.

use_bpm 120
use_random_seed 2026
use_synth :prophet

4.times do
  # 1. the progression: one chord of four, picked by .tick; then a chord inverted and each of its notes
  chord_here = (ring chord_degree(1, :c3, :minor), chord_degree(6, :c3, :minor), chord_degree(4, :c3, :minor), chord_degree(5, :c3, :minor)).tick
  play chord_here, amp: 0.4, duration: 1, release: 0.5
  inverted_chord = chord_invert(chord(:c3, :minor), 1)
  inverted_chord.each { |x| play x - 12, amp: 0.1, duration: 0.5 if x > 0 }
  play 36, amp: 0.3 if spread(3, 8)[0]
  sleep 1

  # 2. a short line from the scale, each note with its own time (two beats)
  pent_line = scale(:c4, :minor_pentatonic)
  octave_up = pent_line.map { |x| x + 12 }
  play_pattern_timed [degree(:v, :c4, :minor), octave_up[2], octave_up[3]], [0.5, 0.5, 1], pitch: -12, release: 0.3

  # 3. one beat: a chord from knit (a repeated note sounds twice), or one random note
  if one_in(2)
    play_chord knit(60, 2, 67, 1), amp: 0.15, release: 0.3
  else
    play choose([64, 67, 70]), duration: 0.5
  end
  sleep 1
end
