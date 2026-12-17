#!/bin/sh
# Runs BOSS TONE STUDIO for KATANA MkII under Wine – only as a reference for cross-checking
# our editor. Everything stays local under data/ (gitignored, not redistributed).
#
# Usage: tools/bts-wine.sh [<bts_katana2_*.zip>]    (default: data/bts_katana2_w210.zip)
#        BTS_DEVTOOLS=1 tools/bts-wine.sh            → CEF DevTools on 127.0.0.1:9333
#
# What the script does (once, on the first run):
#  1. Unpack the installer contents with innoextract (the installer is NOT executed).
#  2. Create a dedicated Wine prefix and isolate it: no Z: drive, no symlinks into home,
#     winemenubuilder disabled (no .desktop/MIME entries in ~/.local).
#  3. Patch the exe: BTS unpacks its HTML UI via Shell.Application/ZIP folder
#     (CopyHere). Wine cannot do that → NULL pointer crash. The patch makes the function
#     report "success" (mov al,1; ret); this script does the unpacking beforehand.
#  4. Copy Liberation/Noto CJK fonts to C:\windows\Fonts and register them –
#     Chrome's DirectWrite proxy ignores fonts outside that folder; without them
#     buttons, selection lists and knob labels stay empty.
#
# In the device dialog choose "KATANA - KATANA MIDI 1" (scroll down the list).
# Do not connect the web editor at the same time.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
zip=${1:-$root/data/bts_katana2_w210.zip}
export WINEPREFIX="$root/data/wine-bts" WINEDEBUG=${WINEDEBUG:--all}
export WINEDLLOVERRIDES="mscoree,mshtml=;winemenubuilder.exe=d"
exe_name='BOSS TONE STUDIO for KATANA MkII.exe'
app="$WINEPREFIX/drive_c/bts"
html_dir="$WINEPREFIX/drive_c/users/$USER/AppData/Local/Roland/BOSS TONE STUDIO for KATANA MkII"

if [ ! -f "$app/$exe_name" ]; then
  [ -f "$zip" ] || { echo "BTS archive not found: $zip" >&2; exit 1; }
  for t in unzip innoextract 7z wine python3; do command -v $t >/dev/null || { echo "missing: $t" >&2; exit 1; }; done
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  mkdir "$tmp/zip" "$tmp/inno"
  unzip -q "$zip" -d "$tmp/zip"
  innoextract -s -d "$tmp/inno" "$tmp"/zip/*/*.exe >/dev/null

  echo "Creating Wine prefix: $WINEPREFIX"
  wineboot -i >/dev/null 2>&1; wineserver -w
  mkdir -p "$app"; cp -r "$tmp"/inno/app/. "$app/"
  python3 -I - "$app/$exe_name" <<'EOF'
import sys
p = sys.argv[1]; d = bytearray(open(p, 'rb').read())
o = 0x40a9b0 - 0x401000 + 0x400           # ZIP unpack function (VA 0x40a9b0, .text RVA 0x1000 @ file 0x400)
if d[o:o+3] == b'\xb0\x01\xc3': sys.exit(0)
assert d[o:o+6] == bytes.fromhex('558bec6aff68'), 'unexpected exe version – patch does not match'
d[o:o+3] = b'\xb0\x01\xc3'               # mov al,1 ; ret
open(p, 'wb').write(d); print('Exe patched (shell ZIP unpacking skipped)')
EOF

  echo "Copying fonts to C:\\windows\\Fonts"
  fonts="$WINEPREFIX/drive_c/windows/Fonts"
  reg="$WINEPREFIX/drive_c/fonts.reg"
  printf 'REGEDIT4\n\n[HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts]\n' > "$reg"
  for fam in "Liberation Sans" "Liberation Serif" "Liberation Mono" "Noto Sans CJK JP"; do
    fc-list "$fam" file | cut -d: -f1 | grep -E '(Liberation|NotoSansCJK-(Regular|Bold)\.ttc)' | sort -u
  done | while read -r f; do
    cp "$f" "$fonts/"; b=$(basename "$f"); printf '"Local %s (TrueType)"="%s"\n' "${b%.*}" "$b" >> "$reg"
  done
  printf '\n[HKEY_CURRENT_USER\\Software\\Wine\\Fonts\\Replacements]\n' >> "$reg"
  for n in Arial Helvetica "Segoe UI" Verdana "Microsoft Sans Serif"; do printf '"%s"="Liberation Sans"\n' "$n" >> "$reg"; done
  printf '"Times New Roman"="Liberation Serif"\n"Courier New"="Liberation Mono"\n' >> "$reg"
  for n in Meiryo "Meiryo UI" "MS Gothic" "MS UI Gothic" "Yu Gothic"; do printf '"%s"="Noto Sans CJK JP"\n' "$n" >> "$reg"; done
  wine regedit /S 'C:\fonts.reg'; wineserver -w
fi

# Isolate (on every start, Wine recreates drives): only C: and COM ports,
# user folders as real folders instead of symlinks into home
find "$WINEPREFIX/dosdevices" -mindepth 1 -maxdepth 1 ! -name 'c:' ! -name 'com*' -exec rm -f {} +
for d in "$WINEPREFIX/drive_c/users/$USER"/*; do
  if [ -L "$d" ]; then rm "$d"; mkdir "$d"; fi
done

# Unpack the HTML UI beforehand (replaces the patched-out shell unpacking)
if [ ! -f "$html_dir/html/index.html" ]; then
  mkdir -p "$html_dir"; 7z x -o"$html_dir" -y "$app/$exe_name" 'html/*' >/dev/null 2>&1 || true
  [ -f "$html_dir/html/index.html" ] || { echo "Could not unpack the HTML" >&2; exit 1; }
fi

set -- "C:\\bts\\$exe_name"
[ "${BTS_DEVTOOLS:-}" = 1 ] && set -- "$@" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9333
cd "$app" && exec wine "$@"
