# Signal Control Ableton Link helper

A small, separate, read-only program that lets Signal Control on the Mac mini follow the tempo and bar position of djay Pro (or any Ableton Link program) on the DJ laptop over the local network. Private use on the owner's own computers.

**Status:** built and tested in a scratch folder only (see "What has been tested"). It is **not installed** next to your launcher and nothing starts by itself. Install only after you have read this page.

## What it is made of

| Part | What it is | Licence |
|---|---|---|
| `linkhelper` | A native Apple Silicon program (C++, about 100 lines of ours on top of Ableton's Link library). Joins Link on request, prints one line of JSON every 50 ms on its standard output, and nothing else. | GPL-2.0-or-later (it links Link) |
| `bridge.mjs` | A Node script (no dependencies). Starts the helper, listens for other Link participants, and serves the helper's lines to a web page on **127.0.0.1 only**. | Ours |
| `Signal Control Link.command` | A double-click launcher that starts the bridge. | Ours |
| `Remove Link helper.command` | Stops anything running and deletes the helper's folder. | Ours |
| `linkpeer` | **Test fixture only.** A stand-in for another Link participant. Never installed. | GPL-2.0-or-later |

## The interface between the helper and Signal Control (documented, small, one direction)

1. **Helper → bridge (standard output, one JSON object per line, every 50 ms):**
   `{"v":1,"enabled":true,"tempo":128.0,"beat":123.4567,"phase":1.4567,"quantum":4,"peers":1,"playing":false,"micros":123456789}`
   - `enabled` is false while the helper is outside Link (then tempo, beat and phase are 0 and `peers` is 0).
   - `tempo` is beats per minute; `beat` is Link's shared beat position; `phase` is the position in the bar (0 up to `quantum`, 4 by default); `peers` counts the OTHER Link participants; `micros` is the helper's own clock in microseconds.
2. **Bridge → helper (its standard input; only the bridge can write to it):** `join <bpm>` and `leave`. Anything else is ignored. There is no command to set a tempo, start or stop a session, or change anything in Link.
3. **Bridge → browser (WebSocket, `ws://127.0.0.1:<port>/link?token=<token>`):** the helper's lines with `"kind":"timing"` added, plus `"kind":"status"` messages (`helper` running or stopped, `policy` waiting or joined, `discovery` listening or unavailable). Whatever a page sends is ignored.

## How it avoids harming the DJ's session ("do no harm")

A Link participant that starts alone founds a session of its own, and when two sessions meet one wins and the others adopt its tempo. A helper that sat in Link by itself could therefore change the DJ's tempo when djay Pro started. So:

- The helper starts **outside Link** (no Link object exists, nothing is sent).
- The bridge **listens** to Link's discovery announcements (it sends nothing) and tells the helper to join only when another participant is announcing, giving it that participant's own tempo as its starting value.
- When the helper is alone again for a few seconds it **leaves** Link, so no session of its own lingers for the next program to adopt.

Tested: the other participant kept its own tempo in every run (see below). Honest limit: Link's rule for two sessions founded within half a second is an order by id, which this design cannot influence; it makes the helper join only after another participant exists and start from that participant's tempo, so even in that rare tie the tempo does not change. The bar position (phase) of a program joining Link is Link's business, not the helper's.

## Security

- Browser-facing service: **127.0.0.1 only**, one port (default 47218), never on the network. Verified: the LAN address of this Mac refuses the connection.
- A **random token** every launch (24 random bytes), printed in the launcher window. A page without it gets HTTP 401.
- **Allowed origins** are named when it starts (your Signal Control address, `http://localhost:4477`); a page from anywhere else gets HTTP 403. The Host header must name this Mac (a defence against DNS rebinding). At most four pages at once.
- **Read-only**: no way to change tempo, start or stop a session, or touch DJ playback.
- No microphone, clipboard, screen or personal files. No elevated privileges: it runs as you (verified: not root). The helper itself opens **no TCP port**; Link uses UDP multicast 224.76.78.75:20808 and temporary UDP ports on the local network only. No router port forwarding, no internet.
- **No automatic start**: no login item, no background service. It ends when you close its window, press Control-C, send it a stop signal, or when the launcher's window closes (the helper then ends within a second).

## What has been tested (2026-12-02, this Mac only)

`tests/signal-control/link-helper-test.mjs` (29 of 29) and `tests/signal-control/e1-link.mjs` (16 of 16): against a separate Link participant process: discovery, tempo, beat advance at exactly the reported tempo (4.2723 beats in 2 s at 128 BPM, both sides), tempo change, disconnection and reconnection, leaving Link when alone, the other participant keeping its tempo, local-only binding, token, origin and host checks, read-only behaviour, helper restart, clean shutdown; and in the app: connection, following tempo and bar position (median position difference 0.04 beat), fallback to manual and recovery. **Not tested:** djay Pro itself, a second computer, Wi-Fi or Ethernet, other Link apps, macOS's Local Network permission dialog on the owner's session. Those are the hardware session.

## Licence obligations (GPL-2.0-or-later, private use approved; distribution NOT approved)

- Ableton's Link library is Copyright 2016 Ableton AG and licensed GPL-2.0-or-later (or commercially). This helper links it, so the helper is GPL-2.0-or-later. `build.sh` copies Ableton's `LICENSE.md`, the GPL text and the exact source commit used next to the built program (`LINK_LICENSE.md`, `GNU-GPL-v2.0.md`, `LINK_SOURCE_COMMIT.txt`).
- **Corresponding source** for any copy of the helper you give to anyone: `linkhelper.cpp`, `build.sh`, and Ableton's Link source at the commit in `LINK_SOURCE_COMMIT.txt` (github.com/Ableton/link, with its `asio-standalone` submodule). Keep all copyright notices.
- **Using it yourself on your own computers is covered.** **Giving it to other artists, or including it in anything shared, is distribution:** it requires offering that source with it and the GPL text, and is **not approved** by the current decision. No commercial licence is bought.
- The Node bridge and launchers are ours and are separate programs that talk to the helper only through the one-line-of-JSON interface above.

## Install, start, stop, remove (only after you approve)

1. Build (already done in a scratch folder; no CMake or extra installs were needed, only Xcode's compiler): `tools/link-helper/build.sh <Link source folder> <output folder>`.
2. Place the output folder `Link helper` next to `Signal Control.command` in `~/Downloads/bearcubz/.claude/signal-control-local/` (it contains `linkhelper`, the licence files, `bridge.mjs` and the two launchers).
3. Start djay Pro (Link on) on the DJ laptop, then double-click **Signal Control Link.command** on the Mac mini. It prints a port and a token. macOS may ask once to allow local network access: choose Allow.
4. In Signal Control: Performance → Sync Engine → "Tempo status and media sync" → Link helper port and token → Connect → choose "Ableton Link" as the tempo source.
5. **Stop:** close the launcher window or press Control-C. **Remove:** double-click **Remove Link helper.command** (it stops the helper and deletes the `Link helper` folder; nothing else was changed), or delete that folder yourself. To turn off the macOS permission: System Settings → Privacy & Security → Local Network.
