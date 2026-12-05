#!/bin/bash
# Starts the Signal Control Link bridge (and, through it, the read-only Link helper). Double-click to start; close this window or press
# Control-C to stop. It does not start by itself and leaves nothing running when it ends.
# It serves the tempo to Signal Control on THIS Mac only (127.0.0.1) and prints the port and token to type into Signal Control.
cd "$(dirname "$0")" || exit 1
ORIGIN="${SC_ORIGIN:-http://localhost:4477}"
if ! command -v node >/dev/null 2>&1; then echo "Node.js was not found. Signal Control's own launcher uses it, so it should be installed."; read -r -p "Press Return to close."; exit 1; fi
[ -x ./linkhelper ] || { echo "linkhelper is missing from this folder."; read -r -p "Press Return to close."; exit 1; }
echo "Signal Control Link helper"
echo "  Start djay Pro (with Link on) on the DJ laptop first. macOS may ask to allow local network access: choose Allow."
echo "  Only the page at $ORIGIN can read it, and only with the token below."
echo
exec node ./bridge.mjs --helper ./linkhelper --origin "$ORIGIN"
