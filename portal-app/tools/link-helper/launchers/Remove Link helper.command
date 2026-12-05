#!/bin/bash
# Removes the Link helper completely: stops it if it is running, then deletes this folder. Nothing else was ever changed:
# no login item, no background service, no system file. (To turn off the macOS permission: System Settings → Privacy & Security → Local Network.)
HERE="$(cd "$(dirname "$0")" && pwd)"
case "$(basename "$HERE")" in "Link helper") ;; *) echo "This does not look like the Link helper folder, so nothing was removed."; read -r -p "Press Return to close."; exit 1;; esac
read -r -p "Remove the Link helper folder ($HERE)? Type remove and press Return: " answer
[ "$answer" = "remove" ] || { echo "Cancelled. Nothing was changed."; read -r -p "Press Return to close."; exit 0; }
pkill -f "$HERE/bridge.mjs" 2>/dev/null; pkill -f "$HERE/linkhelper" 2>/dev/null; sleep 1
cd "$HOME" && rm -rf "$HERE" && echo "The Link helper has been removed."
read -r -p "Press Return to close."
