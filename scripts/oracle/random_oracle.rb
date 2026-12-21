# Differential oracle for src/code/random.ts.
#
# Runs Sonic Pi 4.6.0's own random code (SPRand in server/ruby/core.rb, and the lang-level rrand,
# rrand_i, choose and use_random_seed in server/ruby/lib/sonicpi/lang/core.rb) over a fixed list of
# operations, and prints the results as JSON. The random table is replaced by the synthetic one
# the TypeScript tests use (value i = i / 441000), so Sonic Pi's table is not copied into the repo.
#
# Usage (needs Sonic Pi 4.6.0's server/ruby directory, e.g. from the app bundle; run with its ruby):
#   <sonic-pi ruby> scripts/oracle/random_oracle.rb <server/ruby dir> > src/code/oracle/random-oracle.json

require "json"

server = ARGV.fetch(0) { abort "usage: random_oracle.rb <Sonic Pi server/ruby dir>" }
%w[core paths lib/sonicpi/studio lib/sonicpi/server lib/sonicpi/util lib/sonicpi/osc/osc
   lib/sonicpi/lang/core lib/sonicpi/lang/midi lib/sonicpi/lang/sound lib/sonicpi/runtime].each do |f|
  require File.join(server, f)
end

R = SonicPi::Core::SPRand
STREAM_LENGTH = 441_000
TABLE = Array.new(STREAM_LENGTH) { |i| i / 441_000.0 }
R.define_singleton_method(:random_numbers) { TABLE }

# The same arithmetic as lang/core.rb: rrand (3117-3136), rrand_i (3159-3166), list choose (SPVector#choose, core.rb:722).
def rrand(min, max)
  return min if min == max
  range = (min - max).abs
  r = R.rand!(range)
  r + [min, max].min
end

def rrand_i(min, max)
  return min if min == max
  range = (min - max).abs
  r = R.rand_i!(range.to_i + 1)
  r + [min, max].min
end

def choose(list)
  list[R.rand_i!(list.size)]
end

# One run: each step is [op, *args]; ["seed", n] is use_random_seed (lang/core.rb:3413-3420).
def run(steps)
  steps.map do |op, *args|
    case op
    when "seed" then R.set_seed!(args[0], 0); nil
    when "rand" then R.rand!(args[0])
    when "randI" then R.rand_i!(args[0])
    when "rrand" then rrand(*args)
    when "rrandI" then rrand_i(*args)
    when "choose" then choose(args[0])
    else raise "unknown op #{op}"
    end
  end
end

# Mixed draws, repeated, so the draw counter runs across several rounds.
MIXED = [["rand", 1.0], ["randI", 6], ["rrand", 0.5, -2.5], ["rrandI", 1, 12],
         ["choose", [60, 62, 64, 65, 67]], ["rrand", 3, 3], ["rand", 0.25]].freeze

steps_for = lambda do |seed|
  [["seed", seed]] + Array.new(10) { MIXED }.flatten(1)
end

cases = [0, 42, 440_990, 12_345].map do |seed|
  steps = steps_for.call(seed)
  { "seed" => seed, "steps" => steps, "results" => run(steps) }
end

# A restart in the middle: use_random_seed again after some draws restarts the counter at 0.
restart = [["seed", 7]] + MIXED + [["seed", 7]] + MIXED
cases << { "seed" => 7, "steps" => restart, "results" => run(restart) }

puts JSON.pretty_generate({
  "generatedBy" => "scripts/oracle/random_oracle.rb against Sonic Pi 4.6.0 server/ruby",
  "table" => "value i = i / 441000 (synthetic; Sonic Pi's table is not used)",
  "cases" => cases,
})
