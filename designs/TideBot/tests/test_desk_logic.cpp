#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include "../src/desk.h"

static int passed = 0, failed = 0;

static void check(bool cond, const char *name) {
  if (cond) {
    passed++;
    std::printf("[PASS] %s\n", name);
  } else {
    failed++;
    std::printf("[FAIL] %s\n", name);
  }
}

static void resetDesk(Desk::Ms startTime = 0) {
  Desk::d = Desk::State{};
  Desk::key = Desk::Button{};
  Desk::key.changed = startTime;
  Desk::sensorLost = false;
  Desk::saveFailed = false;
  Desk::pollingActive = false;
  Desk::clearEvents();
  // Arm the state machine clock & button release immunity (100 ms idle)
  Desk::d.tick(startTime + 110);
  Desk::pollButton(startTime, false);
  Desk::pollButton(startTime + 110, false);
}

static void pollSpan(Desk::Ms from, Desk::Ms to, bool down, Desk::Ms step = 5) {
  for (Desk::Ms t = from; t <= to; t += step) {
    Desk::pollButton(t, down);
    if (to - t < step) break;
  }
  Desk::pollButton(to, down);
}

static void singleTap(Desk::Ms t0, Desk::Ms pressMs = 60, Desk::Ms settleMs = 400) {
  pollSpan(t0, t0 + pressMs, true, 5);
  pollSpan(t0 + pressMs + 5, t0 + pressMs + settleMs, false, 5);
}

static void doubleTap(Desk::Ms t0, Desk::Ms pressMs = 50, Desk::Ms gapMs = 80) {
  pollSpan(t0, t0 + pressMs, true, 5);
  pollSpan(t0 + pressMs + 5, t0 + pressMs + gapMs, false, 5);
  Desk::Ms t2 = t0 + pressMs + gapMs + 5;
  pollSpan(t2, t2 + pressMs, true, 5);
  pollSpan(t2 + pressMs + 5, t2 + pressMs + 40, false, 5);
}

static void longPress(Desk::Ms t0, Desk::Ms holdMs = 1750) {
  pollSpan(t0, t0 + holdMs, true, 10);
  pollSpan(t0 + holdMs + 5, t0 + holdMs + 60, false, 10);
}

// Mirror of src/robot.cpp IMU reconnect/failure logic for host verification
struct ImuSim {
  bool online = false, ready = false;
  int failures = 0, stable = 0;
  Desk::Ms retry = 0, prev = 0;
  float bx = 0, by = 0, bz = 1;
  void reconnect() { online = true; ready = false; failures = stable = 0; }
  void step(Desk::Ms now, bool ok, float x, float y, float z) {
    if (!online) {
      if (now - retry >= 3000) { retry = now; reconnect(); prev = now; }
      return;
    }
    if (now - prev < 10) return;
    prev = now;
    if (!ok || !std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z)) {
      stable = 0;
      if (++failures >= 4) { online = ready = false; retry = now; }
      return;
    }
    failures = 0;
    float sq = x * x + y * y + z * z;
    if (!ready) {
      if (sq < 0.80f || sq > 1.22f) { stable = 0; return; }
      if (stable && (std::fabs(x - bx) > 0.055f || std::fabs(y - by) > 0.055f || std::fabs(z - bz) > 0.055f)) stable = 0;
      stable++;
      bx = stable == 1 ? x : bx + (x - bx) / stable;
      by = stable == 1 ? y : by + (y - by) / stable;
      bz = stable == 1 ? z : bz + (z - bz) / stable;
      if (stable >= 32) ready = true;
    }
  }
};

int main() {
  // 1. Glyph completeness for every overlay label character
  const char *labels[] = {
    "CLOCK", "STOPWATCH", "GOOD JOB", "REST DONE", "BREAK", "FOCUS",
    "USB SYNC", "LOCAL", "RUN", "PAUSED", "START", "TAP OK", "DONE",
    "SAVE !", "IMU !", "0123456789:-!"
  };
  bool allGlyphs = true;
  for (auto s : labels) {
    for (const char *p = s; *p; ++p) {
      if (*p != ' ' && Desk::glyph(*p) == 0) {
        std::printf("  missing glyph: '%c' in \"%s\"\n", *p, s);
        allGlyphs = false;
      }
    }
  }
  check(allGlyphs, "Glyph table covers all UI strings (incl. J and V)");

  // 2. Boot-hold immunity: holding button during first 100ms does NOT fire tap
  {
    Desk::d = Desk::State{};
    Desk::key = Desk::Button{};
    Desk::key.changed = 0;
    Desk::pollingActive = false;
    Desk::clearEvents();
    Desk::d.tick(0);
    Desk::pollButton(0, true);
    Desk::pollButton(30, true);
    Desk::pollButton(80, true);
    Desk::pollButton(120, false);
    Desk::pollButton(250, false);
    desk_frame(300, 0, 0, 0, 0, 0);
    check(Desk::d.page == Desk::BUDDY && !Desk::d.running && Desk::popEvent() == 0,
          "Boot-hold immunity ignores touch held during startup");
  }

  // 3. Debounce rejects <25ms glitches
  {
    resetDesk(0);
    Desk::pollButton(200, true);
    Desk::pollButton(215, false); // 15ms glitch
    Desk::pollButton(600, false);
    desk_frame(610, 0, 0, 0, 0, 0);
    check(Desk::d.page == Desk::BUDDY && !Desk::d.running, "25ms debounce rejects 15ms glitch");
  }

  // 4. Quick 35ms tap accepted via high-rate pollButton
  {
    resetDesk(0);
    Desk::d.page = Desk::FOCUS;
    pollSpan(200, 235, true, 5); // 35ms press
    pollSpan(240, 620, false, 5);
    desk_frame(630, 0, 0, 0, 0, 0);
    check(Desk::d.running == true, "Quick 35ms tap accepted and starts Focus");
  }

  // 5. Rapid double-click with 20ms gap switches page (previously merged by 33ms latch)
  {
    resetDesk(0);
    pollSpan(200, 235, true, 5);
    pollSpan(240, 270, false, 5); // 30ms release (>=25ms debounce + tiny gap)
    pollSpan(275, 310, true, 5);
    pollSpan(315, 360, false, 5);
    desk_frame(370, 0, 0, 0, 0, 0);
    check(Desk::d.page == Desk::CLOCK, "Rapid double-tap switches BUDDY -> CLOCK");
  }

  // 6. Full double-tap page cycle: BUDDY -> CLOCK -> FOCUS -> WATCH -> BUDDY
  {
    resetDesk(0);
    Desk::Ms t = 200;
    doubleTap(t); desk_frame(t + 250, 0, 0, 0, 0, 0); t += 400;
    bool p1 = (Desk::d.page == Desk::CLOCK);
    doubleTap(t); desk_frame(t + 250, 0, 0, 0, 0, 0); t += 400;
    bool p2 = (Desk::d.page == Desk::FOCUS);
    doubleTap(t); desk_frame(t + 250, 0, 0, 0, 0, 0); t += 400;
    bool p3 = (Desk::d.page == Desk::WATCH);
    doubleTap(t); desk_frame(t + 250, 0, 0, 0, 0, 0);
    bool p4 = (Desk::d.page == Desk::BUDDY);
    check(p1 && p2 && p3 && p4, "Double-tap cycles BUDDY -> CLOCK -> FOCUS -> WATCH -> BUDDY");
  }

  // 7. Single-tap start/pause + paused long-press 1.6s reset + running long-press does NOT reset or switch page
  {
    resetDesk(0);
    Desk::d.page = Desk::FOCUS;
    Desk::Ms t = 200;
    singleTap(t); desk_frame(t + 500, 0, 0, 0, 0, 0); t += 600;
    bool started = Desk::d.running;
    // Advance 60s while running
    desk_frame(t + 60000, 0, 0, 0, 0, 0); t += 60000;
    // Long press while RUNNING must NOT reset and must NOT switch page
    longPress(t, 1750); desk_frame(t + 1900, 0, 0, 0, 0, 0); t += 2000;
    bool noResetRunning = Desk::d.running && Desk::d.page == Desk::FOCUS && Desk::d.elapsed >= 60000;
    // Pause
    singleTap(t); desk_frame(t + 500, 0, 0, 0, 0, 0); t += 600;
    bool paused = !Desk::d.running && Desk::d.elapsed > 0;
    // Long press while PAUSED resets elapsed and rest
    Desk::d.rest = true;
    longPress(t, 1750); desk_frame(t + 1900, 0, 0, 0, 0, 0);
    bool resetOk = !Desk::d.running && Desk::d.elapsed == 0 && !Desk::d.rest && Desk::d.page == Desk::FOCUS;
    check(started && noResetRunning && paused && resetOk,
          "Focus tap start/pause, running long-press ignored, paused 1.6s hold resets");
  }

  // 8. Focus 25min completion -> alarm=1, total++, rest=true, jump to FOCUS; first tap clears alarm WITHOUT auto-starting rest; 5min break -> alarm=2, total unchanged
  {
    resetDesk(0);
    Desk::d.page = Desk::FOCUS;
    Desk::d.running = true;
    // Switch to CLOCK to verify background timer
    Desk::d.page = Desk::CLOCK;
    Desk::Ms t = 200;
    desk_frame(t + 1500000u, 0, 0, 0, 0, 0); t += 1500000u;
    bool focusDone = (Desk::d.alarm == 1 && Desk::d.total == 1 && Desk::d.page == Desk::FOCUS && Desk::d.rest && !Desk::d.running);
    // Wait >100ms after alarm reset so button re-arms cleanly, then tap once
    pollSpan(t, t + 120, false, 10); t += 130;
    singleTap(t); desk_frame(t + 500, 0, 0, 0, 0, 0); t += 600;
    bool alarmClearedNoAutoStart = (Desk::d.alarm == 0 && Desk::d.rest && !Desk::d.running && Desk::d.page == Desk::FOCUS);
    // Manually start 5min break
    singleTap(t); desk_frame(t + 500, 0, 0, 0, 0, 0); t += 600;
    bool breakRunning = (Desk::d.running && Desk::d.rest);
    desk_frame(t + 300000u, 0, 0, 0, 0, 0); t += 300000u;
    bool breakDone = (Desk::d.alarm == 2 && Desk::d.total == 1 && !Desk::d.rest && !Desk::d.running && Desk::d.page == Desk::FOCUS);
    check(focusDone && alarmClearedNoAutoStart && breakRunning && breakDone,
          "25m Focus -> alarm/NVS+1/jump -> manual ack -> manual 5m break -> alarm=2/total unchanged");
  }

  // 9. Pre-alarm queued event is flushed on alarm transition (doesn't auto-dismiss alarm)
  {
    resetDesk(0);
    Desk::d.page = Desk::FOCUS;
    Desk::d.running = true;
    Desk::d.elapsed = 1499500u;
    // Queue a tap event BEFORE alarm fires in desk_frame
    Desk::pushEvent(Desk::TAP);
    desk_frame(1000, 0, 0, 0, 0, 0); // advances ~890ms -> expires
    check(Desk::d.alarm == 1, "Pre-alarm queued tap is flushed and does not silently dismiss alarm");
  }

  // 10. Stopwatch background timing & paused hold reset
  {
    resetDesk(0);
    Desk::d.page = Desk::WATCH;
    Desk::d.action(Desk::TAP); // start
    Desk::d.action(Desk::NEXT); // back to BUDDY
    desk_frame(12500, 0, 0, 0, 0, 0);
    bool bg = (Desk::d.timing && Desk::d.watch >= 12000 && Desk::d.page == Desk::BUDDY);
    Desk::d.page = Desk::WATCH;
    Desk::d.action(Desk::HOLD); // running -> ignored
    bool noReset = Desk::d.timing && Desk::d.watch >= 12000;
    Desk::d.action(Desk::TAP); // pause
    Desk::d.action(Desk::HOLD); // reset
    check(bg && noReset && !Desk::d.timing && Desk::d.watch == 0,
          "Stopwatch runs in background, ignores running hold, resets when paused");
  }

  // 11. Midnight rollover (23:59:58 + 5s -> 00:00:03)
  {
    resetDesk(0);
    desk_sync(23 * 3600 + 59 * 60 + 58);
    desk_frame(5110, 0, 0, 0, 0, 0); // +5000ms from t=110
    check(Desk::d.synced && Desk::d.wall == 3000u, "Wall-clock rolls over midnight cleanly (23:59:58 + 5s -> 00:00:03)");
  }

  // 12. 32-bit millis() wrap-around (0xFFFFF800 -> 0x00000800 = +4096ms)
  {
    Desk::Ms start = 0xFFFFF800u;
    resetDesk(start);
    desk_sync(12 * 3600);
    Desk::d.page = Desk::FOCUS;
    Desk::d.running = true;
    Desk::d.timing = true;
    desk_frame(start + 110 + 4096, 0, 0, 0, 0, 0);
    check(Desk::d.elapsed == 4096u && Desk::d.watch == 4096u && Desk::d.wall == 12u * 3600000u + 4096u,
          "32-bit millis() wrap-around preserves elapsed, stopwatch, and wall-clock");
  }

  // 13. Double-tap where tap #2 is held >=1.6s produces HOLD, NOT NEXT
  {
    resetDesk(0);
    Desk::d.page = Desk::FOCUS;
    Desk::d.elapsed = 10000;
    pollSpan(200, 250, true, 5);
    pollSpan(255, 320, false, 5);
    pollSpan(325, 2000, true, 10); // long hold on 2nd tap
    pollSpan(2005, 2060, false, 10);
    desk_frame(2070, 0, 0, 0, 0, 0);
    check(Desk::d.page == Desk::FOCUS && Desk::d.elapsed == 0,
          "Hold on 2nd tap triggers HOLD reset, NOT NEXT page switch");
  }

  // 14. Serial command parser validation
  {
    int sec = -1;
    bool ok = true;
    ok &= Desk::parseSerialCmd("STATUS", 6, sec) == Desk::CMD_STATUS;
    ok &= Desk::parseSerialCmd("CAL", 3, sec) == Desk::CMD_CAL;
    ok &= Desk::parseSerialCmd("TIME 08:30:45", 13, sec) == Desk::CMD_TIME_OK && sec == 8 * 3600 + 30 * 60 + 45;
    ok &= Desk::parseSerialCmd("TIME 23:59:59", 13, sec) == Desk::CMD_TIME_OK && sec == 86399;
    ok &= Desk::parseSerialCmd("TIME 24:00:00", 13, sec) == Desk::CMD_TIME_INVALID;
    ok &= Desk::parseSerialCmd("TIME 12:60:00", 13, sec) == Desk::CMD_TIME_INVALID;
    ok &= Desk::parseSerialCmd("TIME 12:00:60", 13, sec) == Desk::CMD_TIME_INVALID;
    ok &= Desk::parseSerialCmd("TIME 9:00:00", 12, sec) == Desk::CMD_TIME_INVALID;
    ok &= Desk::parseSerialCmd("TIME 12:00:00 X", 15, sec) == Desk::CMD_TIME_INVALID;
    ok &= Desk::parseSerialCmd("TIME", 4, sec) == Desk::CMD_TIME_INVALID;
    ok &= Desk::parseSerialCmd("FOO", 3, sec) == Desk::CMD_UNKNOWN;
    ok &= Desk::parseSerialCmd("", 0, sec) == Desk::CMD_NONE;
    check(ok, "Serial parser validates STATUS, CAL, TIME HH:MM:SS, malformed TIME, and unknown cmds");
  }

  // 15. IMU reconnect & stability state machine (4 failures -> offline -> 3s retry -> 32 stable)
  {
    ImuSim imu;
    imu.reconnect();
    Desk::Ms t = 100;
    for (int i = 0; i < 4; i++) { imu.step(t, false, 0, 0, 0); t += 20; }
    bool wentOffline = !imu.online && !imu.ready;
    // Before 3s retry, stays offline
    imu.step(t + 2000, true, 0, 0, 1);
    bool stayedOffline = !imu.online;
    // At 3s retry, reconnects and needs 32 stable samples
    t += 3050;
    imu.step(t, true, 0, 0, 1);
    bool reconnecting = imu.online && !imu.ready;
    for (int i = 0; i < 31; i++) { t += 15; imu.step(t, true, 0, 0, 1); }
    bool notReadyYet = imu.online && !imu.ready;
    // Disturbance resets stability counter
    t += 15; imu.step(t, true, 0.5f, 0, 1.5f);
    bool disturbedReset = (imu.stable == 0 && !imu.ready);
    for (int i = 0; i < 32; i++) { t += 15; imu.step(t, true, 0, 0, 1); }
    check(wentOffline && stayedOffline && reconnecting && notReadyYet && disturbedReset && imu.ready,
          "IMU 4-failure offline -> 3s retry -> 32 stable calibration & disturbance reset");
  }

  std::printf("\nSUMMARY: %d passed, %d failed\n", passed, failed);
  return failed == 0 ? 0 : 1;
}
