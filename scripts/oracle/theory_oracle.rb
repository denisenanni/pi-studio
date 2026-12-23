# Differential oracle for the theory functions in src/code (theory.ts, theoryTables.ts).
#
# Evaluates each case's code with Sonic Pi 4.6.0's own lang modules and prints code and result as JSON;
# src/code/theory.oracle.test.ts evaluates the same code with PiStudio's interpreter.
#
# Usage (Sonic Pi 4.6.0's server directory, e.g. from the app bundle; run with its ruby):
#   <sonic-pi ruby> scripts/oracle/theory_oracle.rb <server/ruby dir> > src/code/oracle/theory-oracle.json

require "json"

server = ARGV.fetch(0) { abort "usage: theory_oracle.rb <Sonic Pi server/ruby dir>" }
%w[core paths lib/sonicpi/studio lib/sonicpi/server lib/sonicpi/util lib/sonicpi/osc/osc
   lib/sonicpi/lang/core lib/sonicpi/lang/midi lib/sonicpi/lang/sound lib/sonicpi/runtime
   lib/sonicpi/lang/western_theory].each { |f| require File.join(server, f) }

LANG_OBJECT = Object.new
[SonicPi::Lang::Core, SonicPi::Lang::Sound, SonicPi::Lang::WesternTheory].each { |m| LANG_OBJECT.extend(m) }

def plain(v)
  case v
  when Numeric, true, false, nil then v
  else v.to_a.map { |x| plain(x) }
  end
end

$cases = []
def add(code)
  $cases << [code, plain(LANG_OBJECT.instance_eval(code))]
rescue StandardError
  $cases << [code, "error"]
end

def lit(x)
  x =~ /\A[a-z_]\w*\z/i ? ":#{x}" : x.inspect
end

SCALES = SonicPi::Scale::SCALE.keys.map(&:to_s)
CHORDS = SonicPi::Chord::CHORD.keys.map(&:to_s)

SCALES.each do |s|
  add "scale(:c4, #{lit(s)})"
  add "scale(:eb3, #{lit(s)}, num_octaves: 2)"
  add "scale(60.5, #{lit(s)})"
  add "scale(#{lit(s)})"
end
CHORDS.each do |c|
  add "chord(:c, #{lit(c)})"
  add "chord(:fs3, #{lit(c)}, num_octaves: 2)"
  add "chord(:a2, #{lit(c)}, invert: 1)"
  add "chord(:a2, #{lit(c)}, invert: -2)"
  add "chord(#{lit(c)})"
end
add "chord(:c)"
add "chord(nil, :major)"
add "chord(60.5, :major)"
add "chord(:c, :nothing)"
add "scale(:c, :nothing)"

(-4..5).each { |i| add "chord_invert([60, 64, 67], #{i})" }
add "chord_invert([67, 60, 64], 0)"
add "chord_invert([60, 64, 67], 0.5)"
add "chord_invert([60, 64, 67], -0.5)"

%w[major minor minor_pentatonic harmonic_minor hirajoshi rast].each do |s|
  (0..16).each { |d| add "degree(#{d}, :c4, :#{s})" }
  %w[i ii iii iv v vi vii viii ix x].each { |d| add "degree(:#{d}, :e3, :#{s})" }
  %w[p3 a3 aa3 d3 dd3 ai dv].each { |d| add "degree(:#{d}, :c4, :#{s})" }
  (0..9).each do |d|
    add "chord_degree(#{d}, :c4, :#{s})"
    add "chord_degree(#{d}, :a3, :#{s}, 3)"
  end
  %w[i iv v vii].each { |d| add "chord_degree(:#{d}, :d3, :#{s}, 5)" }
  (-2..3).each { |i| add "chord_degree(5, :c4, :#{s}, 4, invert: #{i})" }
end
add "chord_degree(1, :c4)"
add "chord_degree(1, :c4, invert: 1)"
add "degree(1.5, :c4, :major)"
add "degree(0.5, :c4, :major)"
add "degree(1.0/0, :c4, :major)"
add "chord_degree(1.0/0, :c4, :major)"
# Keyword options with the scale or count left out, and augmentation prefixes: Sonic Pi raises for each.
add "chord_degree(:i, :d3, invert: 1)"
add "chord_degree(:i, :d3, :major, invert: 1)"
add "chord_degree(:i, :d3, :major, 4, invert: 1)"
add "chord_degree(:a3, :c4, :major)"
add "chord_degree(:a3, :c4, :major, 4)"
%w[false nil 2.0 -1 0].each { |n| add "chord(:c, :major, num_octaves: #{n})" }
%w[false nil 2.5 -1 0].each { |n| add "scale(:c4, :major, num_octaves: #{n})" }

# spread (core.rb:1714-1752) and knit (core.rb:1675-1684): the same arithmetic on the same inputs.
(0..8).each do |accents|
  (1..8).each do |size|
    add "spread(#{accents}, #{size})"
    add "spread(#{accents}, #{size}, rotate: 1)"
    add "spread(#{accents}, #{size}, rotate: -2)"
    add "spread(#{accents}, #{size}, rotate: 2.5)"
  end
end
add "spread(3, 8, rotate: 0)"
add "spread(5, 13, rotate: 3)"
add "knit(1, 5)"
add "knit(60, 2, 64, 3)"
add "knit(60, 2.5)"
add "knit(60, 0, 64, 2)"
add "knit(60, -1, 64, 2)"
add "knit(60, 1, 64)"
add "chord(:c, :major).map { |x| x + 12 }"
add "scale(:c4, :major).map { |x| x * 2 }"
add "chord(:c, :major).each { |x| x }"
add "knit(1, 5).each { |x| x }"
add "spread(-1, 4)"
add "spread(-1, 0)"
add "spread(5, 5, rotate: 2)"

puts "{\"generatedBy\": \"scripts/oracle/theory_oracle.rb against Sonic Pi 4.6.0 server/ruby\", \"cases\": ["
puts $cases.map { |c| JSON.generate(c) }.join(",\n")
puts "]}"
