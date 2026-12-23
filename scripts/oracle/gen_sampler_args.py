# Writes src/project/fixtures/sampler-args.json from Sonic Pi's own lang/sound.rb (the simple sampler
# argument list, line 75). Usage: python3 scripts/oracle/gen_sampler_args.py <path to sound.rb>
import json, re, sys, pathlib

src = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
m = re.search(r"@simple_sampler_args = \[(.*?)\]", src)
if not m:
    sys.exit("simple_sampler_args not found")
keys = [k.strip().lstrip(":") for k in m.group(1).split(",") if k.strip()]
out = {"source": "lang/sound.rb:75 (@simple_sampler_args), Sonic Pi 4.6.0", "simple": keys}
dest = pathlib.Path(__file__).resolve().parents[2] / "src/project/fixtures/sampler-args.json"
dest.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
print("wrote", dest, len(keys), "keys")
