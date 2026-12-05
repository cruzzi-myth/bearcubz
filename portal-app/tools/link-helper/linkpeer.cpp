// TEST FIXTURE ONLY (never shipped to the owner's launcher folder): a stand-in for "someone else on the Link network", such as djay Pro on the
// DJ laptop. It joins Link, sets a tempo and starts playing, and follows commands on standard input ("tempo 130", "stop", "play", "quit").
// It is used only to check the read-only helper against a different PROCESS. It is built from the same Link library, so it is not an
// independent implementation; the independent check is djay Pro itself, in the hardware session.
// Licence: GNU General Public License, version 2 or later (it links Ableton's Link library).
#include <ableton/Link.hpp>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <string>
#include <thread>

int main(int argc, char** argv) {
  double tempo = argc > 1 ? std::atof(argv[1]) : 128.0;
  if (!(tempo >= 20.0 && tempo <= 999.0)) tempo = 128.0;
  ableton::Link link(tempo);
  link.enableStartStopSync(true);
  link.enable(true);
  {
    auto state = link.captureAppSessionState();
    const auto now = link.clock().micros();
    state.setTempo(tempo, now);
    state.setIsPlaying(true, now);
    link.commitAppSessionState(state);
  }
  std::printf("peer ready tempo %.2f\n", tempo); std::fflush(stdout);
  std::string line;
  while (std::getline(std::cin, line)) {
    auto state = link.captureAppSessionState();
    const auto now = link.clock().micros();
    if (line.rfind("tempo ", 0) == 0) state.setTempo(std::atof(line.c_str() + 6), now);
    else if (line == "stop") state.setIsPlaying(false, now);
    else if (line == "play") state.setIsPlaying(true, now);
    else if (line == "status") { std::printf("status tempo %.4f peers %zu\n", state.tempo(), static_cast<size_t>(link.numPeers())); std::fflush(stdout); continue; }
    else if (line == "quit") break;
    link.commitAppSessionState(state);
  }
  link.enable(false);
  return 0;
}
