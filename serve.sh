#!/bin/sh
# Starts the web editor locally (Web MIDI requires https or localhost).
cd "$(dirname "$0")/web" && echo "→ http://localhost:8765  (Chromium/Chrome/Edge; ?demo starts without a device)" && exec python3 -m http.server 8765 --bind 127.0.0.1
