#!/bin/sh
# Generates web/data/katana_mk2.json, docs/PARAMETERS.md and firmware/katana_mk2_params.h
# from Katana FxFloorBoard MK2 (GPL v3) – no Roland data involved.
# Optionally compares the result with BOSS Tone Studio's address table (only read locally, not used for the output).
#
# Usage: tools/build_data.sh <Katana_Mk2_FxFloorBoard_source_code_*.zip> [<bts_katana2_*.zip>]
# Requires: unzip, python3 (+ innoextract, 7z for the optional comparison). Archives are only unpacked and read as text.
set -eu
[ $# -ge 1 ] || { echo "Usage: $0 <FxFloorBoard-MK2-source-zip> [<BTS-zip> for comparison]" >&2; exit 1; }
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/fx"
unzip -q "$1" -d "$tmp/fx"
mkdir -p "$root/web/data"
python3 -I "$root/tools/extract_params_gpl.py" "$(dirname "$(ls "$tmp"/fx/*/midi.xml)")" "$root/web/data/katana_mk2.json"
python3 -I "$root/tools/gen_docs.py"

if [ $# -ge 2 ]; then
  mkdir "$tmp/bts" "$tmp/inno" "$tmp/html"
  unzip -q "$2" -d "$tmp/bts"
  innoextract -s -d "$tmp/inno" "$tmp"/bts/*/*.exe >/dev/null
  7z x -o"$tmp/html" -y "$tmp"/inno/app/*.exe >/dev/null 2>&1 || true   # appended ZIP containing html/
  python3 -I "$root/tools/extract_params.py" "$tmp/html/html/js/config/address_map.js" "$(ls "$tmp"/fx/*/midi.xml)" "$tmp/roland.json"
  echo "--- comparison with BOSS Tone Studio (local only) ---"
  python3 -I "$root/tools/compare_params.py" "$tmp/roland.json" "$root/web/data/katana_mk2.json"
fi
