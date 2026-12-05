// Signal Control Link helper: a READ-ONLY Ableton Link listener.
//
// Every 50 ms it writes ONE line of JSON to standard output describing what it sees:
//   {"v":1,"enabled":true,"tempo":128.0,"beat":123.4567,"phase":1.4567,"quantum":4,"peers":1,"playing":true,"micros":123456789}
// It never changes anything: it does not set the tempo, start or stop a session, or propose a beat. It opens no port of its own except Link's own
// (UDP multicast 224.76.78.75:20808 and Link's temporary UDP ports on the local network). It reads nothing from the machine: no microphone, files,
// clipboard or screen. It ends when standard input closes, or on SIGINT or SIGTERM, leaving the Link session at once.
//
// DO NO HARM. A Link participant that is created alone founds a session of its own, and when two sessions meet one of them wins and the other
// participants adopt its tempo. A helper that sat in Link by itself, and then met the DJ's program, could therefore change the DJ's tempo. So:
//   * the helper starts OUTSIDE Link: no Link object exists and nothing is sent;
//   * its parent (the bridge), having LISTENED for another participant's announcement, tells it "join <tempo>" on standard input, and only then is
//     the Link object created (so its session is brand new, the youngest, and it adopts the existing session) with the other participant's own
//     tempo as its starting value (so even a tie could not change the tempo);
//   * "leave" destroys the Link object again when nobody else is left, so no session of ours lingers for the next program to adopt.
// "join" and "leave" are the only commands, and they are accepted only from the parent's standard input.
//
// Licence: GNU General Public License, version 2 or later, because it is built on Ableton's Link library (also GPL-2.0-or-later). See README.md in
// this folder for the corresponding-source and distribution notes. Link is Copyright 2016, Ableton AG, Berlin.
#include <ableton/Link.hpp>
#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <thread>
#include <unistd.h>
#include <poll.h>

static std::atomic<bool> g_stop{false};
static void onSignal(int) { g_stop = true; }

int main(int argc, char** argv) {
  double quantum = 4.0;
  int intervalMs = 50;
  for (int i = 1; i < argc; i += 1) {
    if (!std::strcmp(argv[i], "--quantum") && i + 1 < argc) quantum = std::atof(argv[++i]);
    else if (!std::strcmp(argv[i], "--interval-ms") && i + 1 < argc) intervalMs = std::atoi(argv[++i]);
    else if (!std::strcmp(argv[i], "--version")) { std::puts("signal-control-link-helper 2 (read-only, joins only on request)"); return 0; }
    else if (!std::strcmp(argv[i], "--help")) { std::puts("usage: linkhelper [--quantum 4] [--interval-ms 50]\nRead-only. Starts outside Link; \"join <bpm>\" and \"leave\" on stdin. One JSON line per interval on stdout. Ends when stdin closes."); return 0; }
  }
  if (!(quantum >= 1.0 && quantum <= 32.0)) quantum = 4.0;
  if (intervalMs < 10) intervalMs = 10;
  if (intervalMs > 1000) intervalMs = 1000;
  std::signal(SIGINT, onSignal);
  std::signal(SIGTERM, onSignal);

  std::unique_ptr<ableton::Link> link; // empty while outside Link
  std::string pending;
  struct pollfd in { STDIN_FILENO, POLLIN, 0 };
  auto next = std::chrono::steady_clock::now();
  while (!g_stop) {
    // Standard input closing (the program that started the helper has gone) ends the helper: it never outlives its parent.
    if (poll(&in, 1, 0) > 0) {
      if (in.revents & (POLLHUP | POLLERR)) break;
      if (in.revents & POLLIN) {
        char buffer[256]; const ssize_t n = read(STDIN_FILENO, buffer, sizeof buffer);
        if (n <= 0) break;
        pending.append(buffer, static_cast<size_t>(n));
        if (pending.size() > 4096) pending.clear();
        size_t at;
        while ((at = pending.find('\n')) != std::string::npos) {
          const std::string cmd = pending.substr(0, at); pending.erase(0, at + 1);
          if (cmd.rfind("join", 0) == 0 && !link) {
            double bpm = cmd.size() > 5 ? std::atof(cmd.c_str() + 5) : 0.0;
            if (!(bpm >= 20.0 && bpm <= 999.0)) bpm = 120.0;
            link = std::make_unique<ableton::Link>(bpm);
            link->enableStartStopSync(true);
            link->enable(true);
          } else if (cmd == "leave" && link) { link->enable(false); link.reset(); }
          // anything else is ignored
        }
      }
    }

    const bool enabled = static_cast<bool>(link);
    double tempo = 0.0, beat = 0.0, phase = 0.0; bool playing = false; size_t peers = 0; long long micros = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    if (enabled) {
      const auto state = link->captureAppSessionState(); // a read: nothing is committed back
      const auto now = link->clock().micros();
      tempo = state.tempo(); beat = state.beatAtTime(now, quantum); phase = state.phaseAtTime(now, quantum); playing = state.isPlaying();
      peers = static_cast<size_t>(link->numPeers()); micros = static_cast<long long>(now.count());
    }
    std::printf("{\"v\":1,\"enabled\":%s,\"tempo\":%.4f,\"beat\":%.5f,\"phase\":%.5f,\"quantum\":%.0f,\"peers\":%zu,\"playing\":%s,\"micros\":%lld}\n", enabled ? "true" : "false", std::isfinite(tempo) ? tempo : 0.0, std::isfinite(beat) ? beat : 0.0, std::isfinite(phase) ? phase : 0.0, quantum, peers, playing ? "true" : "false", micros);
    std::fflush(stdout);
    next += std::chrono::milliseconds(intervalMs);
    std::this_thread::sleep_until(next);
  }
  if (link) link->enable(false);
  return 0;
}
