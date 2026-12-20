# MPU6050 Gesture Checker & Laptop Controller Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an Arduino Uno MPU6050 serial firmware and a zero-dependency Node.js + Windows PowerShell Gesture Checker dashboard that verifies sensor wiring/tilt live and triggers Windows scroll up/down and volume up/down.

**Architecture:** The Arduino Uno reads raw MPU6050 accel/gyro over `Wire.h` (`0x68`/`0x69`) and streams complementary-filtered pitch/roll JSON lines at `115200` baud. A Node.js `v24.20.0` server evaluates gestures (zero-calibration, deadzone, dominant-axis lock, cooldown, and `liveControl` safety gate), communicates with Windows `COM4` and Win32 `user32.dll` input via a persistent PowerShell `.NET` bridge, and streams live telemetry via Server-Sent Events (SSE) to a browser dashboard on `http://127.0.0.1:3456`.

**Tech Stack:** Arduino C++ (`Wire.h`, `arduino:avr:uno`), Node.js `v24.20.0` (`node:http`, `node:child_process`, `node:test`), Windows PowerShell 5.1 (`.NET System.IO.Ports.SerialPort` + Win32 `user32.dll` P/Invoke), HTML/CSS/Vanilla JS.

**Spec:** `C:\Users\sharm\.gemini\antigravity\scratch\mpu6050-gesture-control\docs\2026-12-20-mpu6050-gesture-control-design.md`

## Global Constraints

- Target board/port defaults: `arduino:avr:uno` on `COM4` at `115200` baud (selectable in UI if port changes).
- Zero Python installation and zero third-party `npm` or Arduino library dependencies (built-in `Wire.h` and built-in Node.js `v24.20.0` modules only).
- Server must bind strictly to `127.0.0.1` (default port `3456`).
- `liveControl` must default to `false` (**Test Only** mode) on startup.
- Dominant-axis lock, configurable deadzone (default `18` deg), and cooldowns (default `180` ms scroll, `220` ms volume) must prevent accidental triggers.

## Review Focus

1. Partial, malformed, or `{"ok":false,"err":"NO_MPU6050"}` serial lines must update sensor error state cleanly without crashing or firing gestures (tested in Task 2).
2. Simultaneous pitch and roll tilt past deadzone must trigger only the dominant axis so scrolling never leaks into volume changes (tested in Task 2).
3. `liveControl === false` and rapid 33 Hz samples inside cooldown must suppress OS input dispatch while still updating UI gesture previews (tested in Task 2 and Task 4).
4. Non-finite (`NaN`/`Infinity`) readings and mid-session `Calibrate Zero` offsets must be handled safely without throwing or drifting (tested in Task 2).
5. `COM4` locked by another app (`COM_BUSY`), missing COM port (`COM_NOT_FOUND`), or invalid API payloads (`400`) must surface clear status in the UI without crashing the server (tested in Task 3 and Task 4).

---

### Task 1: Arduino Uno MPU6050 `Wire.h` Firmware

**Files:**
- Create: `firmware/mpu6050-gesture/sketch.yaml`
- Create: `firmware/mpu6050-gesture/mpu6050-gesture.ino`

**Interfaces:**
- Produces serial JSON protocol at `115200` baud (newline-delimited):
  - Connected sample: `{"ok":true,"addr":"0x68","pitch":1.4,"roll":-0.8,"ax":...,"ay":...,"az":...,"gx":...,"gy":...,"gz":...}`
  - Missing sensor: `{"ok":false,"err":"NO_MPU6050"}`

- [ ] **Step 1: Write `firmware/mpu6050-gesture/sketch.yaml`**

Pin `default_fqbn: arduino:avr:uno` and `default_port: COM4`.

- [ ] **Step 2: Write `firmware/mpu6050-gesture/mpu6050-gesture.ino`**

Implement I2C probe (`0x68`, fallback `0x69`), `Wire.setWireTimeout(3000, true)` (guarded for AVR), `PWR_MGMT_1` wake (`0x6B = 0x00`), 14-byte burst read (`0x3B..0x48`), complementary filter (`alpha = 0.96`) computing `pitch` and `roll` in degrees, ~30 ms loop cadence (`~33 Hz`), and 1 s auto-reprobe when `NO_MPU6050` is reported.

- [ ] **Step 3: Compile with `arduino-cli.exe` to verify zero errors**

Run: `& 'C:\Users\sharm\AppData\Local\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe' compile 'C:\Users\sharm\.gemini\antigravity\scratch\mpu6050-gesture-control\firmware\mpu6050-gesture'`
Expected: Exit code `0`, prints flash/RAM usage for `arduino:avr:uno`.

---

### Task 2: Gesture Evaluator & Serial Telemetry Parser

**Files:**
- Create: `src/gesture.mjs`
- Create: `tests/gesture.test.mjs`

**Interfaces:**
- Produces:
  - `DEFAULT_CONFIG` (`deadzoneDeg: 18`, `scrollCooldownMs: 180`, `volumeCooldownMs: 220`, `invertPitch: false`, `invertRoll: false`, `liveControl: false`)
  - `parseSerialLine(line: string) -> { type: 'sample', data } | { type: 'sensor_error', err } | { type: 'invalid' }`
  - `createGestureEngine(initialConfig?) -> { evaluate(sample, nowMs), calibrate(), getState(), updateConfig(patch) }`
    - `evaluate` returns `{ gesture: 'NEUTRAL'|'SCROLL_UP'|'SCROLL_DOWN'|'VOL_UP'|'VOL_DOWN', action: string|null, pitch: number, roll: number, rawPitch: number, rawRoll: number }`

- [ ] **Step 1: Write failing unit tests in `tests/gesture.test.mjs`**

Cover:
1. Parsing valid sample JSON, `{"ok":false,"err":"NO_MPU6050"}`, and partial/garbled serial lines.
2. Pitch `+25` → `SCROLL_UP`, Pitch `-25` → `SCROLL_DOWN`, Roll `+25` → `VOL_UP`, Roll `-25` → `VOL_DOWN`, inside deadzone → `NEUTRAL`.
3. Dominant-axis lock (`pitch: 30, roll: 20` → `SCROLL_UP`, not volume).
4. Cooldown gating (`180 ms` scroll / `220 ms` volume) and `liveControl: false` returning `gesture` for UI preview with `action: null`.
5. `calibrate()` centering current pitch/roll to `0`, `invertPitch`/`invertRoll` flipping directions, and non-finite `NaN` values rejected safely.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/gesture.test.mjs`
Expected: FAIL (`Cannot find module '../src/gesture.mjs'`).

- [ ] **Step 3: Implement `src/gesture.mjs`**

Implement `DEFAULT_CONFIG`, `parseSerialLine`, and `createGestureEngine` cleanly with pure functions and no external dependencies.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/gesture.test.mjs`
Expected: PASS (all tests green).

---

### Task 3: Windows Serial & Input Bridge

**Files:**
- Create: `bridge/win-bridge.ps1`
- Create: `src/serial-bridge.mjs`
- Create: `tests/serial-bridge.test.mjs`

**Interfaces:**
- Consumes: `parseSerialLine` interface expectations (`line` strings)
- Produces:
  - `bridge/win-bridge.ps1` accepting `-Port <COMx>` `-Baud 115200`, emitting JSON status/data lines (`{"event":"status","status":"OPEN_OK"|"COM_BUSY"|"COM_NOT_FOUND","port":"COM4","message":"..."}` and `{"event":"serial","line":"..."}`) and reading stdin commands (`SCROLL_UP`, `SCROLL_DOWN`, `VOL_UP`, `VOL_DOWN`, `PORTS`, `EXIT`).
  - `createSerialBridge({ port, baud, spawnFn? }) -> { start(), stop(), setPort(port), sendAction(action), listPorts(), onMessage(cb) }`

- [ ] **Step 1: Write failing unit tests in `tests/serial-bridge.test.mjs`**

Using a mock `spawnFn` (fake child process with stdin/stdout streams), verify:
1. Emits parsed bridge status (`OPEN_OK`, `COM_BUSY`, `COM_NOT_FOUND`) and serial telemetry lines.
2. `sendAction('SCROLL_UP')` writes `SCROLL_UP\n` to child stdin and rejects unknown action names.
3. `setPort('COM5')` cleanly restarts the bridge with `-Port COM5` and rejects malformed port names (e.g. shell injection strings).

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/serial-bridge.test.mjs`
Expected: FAIL (`Cannot find module '../src/serial-bridge.mjs'`).

- [ ] **Step 3: Implement `bridge/win-bridge.ps1` and `src/serial-bridge.mjs`**

- `win-bridge.ps1`: Compile Win32 `user32.dll` P/Invoke (`mouse_event` with `MOUSEEVENTF_WHEEL = 0x0800`, delta `+/-120`; `keybd_event` with `VK_VOLUME_UP = 0xAF`, `VK_VOLUME_DOWN = 0xAE`), poll `SerialPort.ReadLine()` on a short read timeout (`100 ms`) while draining stdin commands non-blockingly via background runspace/async `Console.In.ReadLineAsync()` so serial reading and Win32 input never deadlock each other!
- `src/serial-bridge.mjs`: Validate COM port regex `/^COM\d{1,3}$/i` and action whitelist, manage child process lifecycle, and emit structured events.

- [ ] **Step 4: Run tests and PowerShell syntax check**

Run: `node --test tests/serial-bridge.test.mjs` and PowerShell `[System.Management.Automation.Language.Parser]::ParseFile(...)` on `bridge/win-bridge.ps1`.
Expected: PASS with zero syntax errors.

---

### Task 4: Node.js Server, Gesture Checker Dashboard & Integration Tests

**Files:**
- Create: `package.json`
- Create: `src/server.mjs`
- Create: `public/index.html`
- Create: `public/styles.css`
- Create: `public/app.js`
- Create: `start.bat`
- Create: `tests/server.test.mjs`

**Interfaces:**
- Consumes: `createGestureEngine`, `parseSerialLine` (`src/gesture.mjs`), `createSerialBridge` (`src/serial-bridge.mjs`)
- Produces:
  - `createAppServer({ host, port, bridge, engine })` serving `public/*`, `GET /events` (SSE), `GET /api/state`, `POST /api/config`, `POST /api/calibrate`, `POST /api/port`, `POST /api/test-action`, `GET /api/ports`.

- [ ] **Step 1: Write failing HTTP/SSE integration tests in `tests/server.test.mjs`**

Spin up `createAppServer` on an ephemeral port (`port: 0`) with a mocked bridge, verify:
1. `GET /` serves `200 text/html`.
2. `GET /api/state` returns `liveControl: false` initially and `deadzoneDeg: 18`.
3. `POST /api/config` updates `deadzoneDeg` / `liveControl`, and `POST /api/calibrate` zeros current pitch/roll.
4. Simulated serial sample triggers `bridge.sendAction` only when `liveControl === true`.
5. `POST /api/port` rejects invalid port (`400`), `POST /api/test-action` rejects invalid action (`400`) and dispatches valid action (`200`).

- [ ] **Step 2: Run integration tests to verify they fail**

Run: `node --test tests/server.test.mjs`
Expected: FAIL (`Cannot find module '../src/server.mjs'`).

- [ ] **Step 3: Implement `package.json`, `src/server.mjs`, `public/*`, and `start.bat`**

Build a crisp dark/high-contrast Gesture Checker dashboard:
- Header bar: COM port selector + Reconnect button + live connection/wiring badge (`COM4` + `MPU6050 @ 0x68` / `NO_MPU6050` / `COM_BUSY`) + prominent **Test Only / LIVE CONTROL** toggle.
- Left card: Live 2D tilt target visualizer (dot moves with pitch/roll relative to deadzone ring), pitch/roll degrees, raw accel/gyro readouts, and MPU6050 wiring reference (`VCC->5V`, `GND->GND`, `SDA->A4`, `SCL->A5`).
- Right card: Big active gesture banner (`NEUTRAL`, `SCROLL UP`, `SCROLL DOWN`, `VOLUME UP`, `VOLUME DOWN`), **Calibrate Zero** button, **Deadzone** & **Cooldown** sliders, **Invert Pitch / Invert Roll** checkboxes, **Manual Action Test** buttons (`Scroll Up`, `Scroll Down`, `Vol Up`, `Vol Down`), and live scrollable action log.
- `start.bat`: Starts `node src/server.mjs` and opens `http://127.0.0.1:3456`.

- [ ] **Step 4: Run full test suite (`node --test`) and compile firmware**

Run: `node --test` and re-verify `arduino-cli.exe compile`
Expected: All unit & integration tests PASS, firmware compiles with exit code `0`.
