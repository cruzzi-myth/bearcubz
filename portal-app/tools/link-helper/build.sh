#!/bin/bash
# Builds the Link helper (and the test fixture) for Apple Silicon with the compiler that ships with Xcode. No CMake is needed.
#   tools/link-helper/build.sh <folder with Ableton's Link source (git clone --recurse-submodules https://github.com/Ableton/link)> <output folder>
# Nothing is installed anywhere: the two programs are written to the output folder you name.
set -euo pipefail
LINK="${1:?folder with the Link source}"; OUT="${2:?output folder}"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"
[ "$(uname -m)" = "arm64" ] || { echo "This build is meant for Apple Silicon (arm64)."; exit 1; }
FLAGS=(-std=c++17 -O2 -arch arm64 -DLINK_PLATFORM_MACOSX=1 -I "$LINK/include" -I "$LINK/modules/asio-standalone/asio/include" -Wno-deprecated-declarations)
clang++ "${FLAGS[@]}" "$HERE/linkhelper.cpp" -o "$OUT/linkhelper" -framework CoreFoundation
clang++ "${FLAGS[@]}" "$HERE/linkpeer.cpp" -o "$OUT/linkpeer" -framework CoreFoundation
( cd "$LINK" && git rev-parse HEAD ) > "$OUT/LINK_SOURCE_COMMIT.txt" 2>/dev/null || true
cp "$LINK/LICENSE.md" "$OUT/LINK_LICENSE.md"; cp "$LINK/GNU-GPL-v2.0.md" "$OUT/GNU-GPL-v2.0.md"
# The package the owner would receive: the helper, the bridge (its one import points at the copy beside it), the discovery reader, the launchers,
# the licence files and the README. Written to the output folder only.
sed "s#'../signal-link/linkProtocol.mjs'#'./linkProtocol.mjs'#" "$HERE/bridge.mjs" > "$OUT/bridge.mjs"
cp "$HERE/../signal-link/linkProtocol.mjs" "$OUT/linkProtocol.mjs"
cp "$HERE/launchers/"*.command "$OUT/"; chmod +x "$OUT/"*.command
cp "$HERE/README.md" "$HERE/linkhelper.cpp" "$HERE/build.sh" "$OUT/"
lipo -info "$OUT/linkhelper"; echo "built into $OUT"
