# MPU6050 Arduino Uno Gesture Checker & Laptop Controller — Design

**Date:** 2026-12-20  
**Location:** `C:\Users\sharm\.gemini\antigravity\scratch\mpu6050-gesture-control`

## 1. Intent & Why
You have an Arduino Uno connected on `COM4` and want to use an **MPU6050** 6-axis accelerometer/gyroscope sensor to control your Windows laptop (**scroll up, scroll down, volume up, volume down**) while having laptop software to **visually check, test, and calibrate** the sensor and gestures.

## 2. Goals, Non-Goals, and Anti-Goals
- **Goals:**
  1. Stream clean pitch/roll tilt data and MPU6050 connection diagnostics from the Arduino Uno (`COM4`) using only built-in `Wire.h` (no third-party Arduino libraries required).
  2. Provide a local laptop web dashboard (`http://127.0.0.1:3456`) to inspect wiring status, live pitch/roll angles, raw accelerometer/gyro values, and detected gestures in real time.
  3. Trigger real Windows OS scrolling (`Scroll Up` / `Scroll Down`) and system volume (`Volume Up` / `Volume Down`) when **Live Control** is enabled.
  4. Allow **Calibrate Zero**, adjustable **Deadzone (°)**, **Repeat Interval (ms)**, axis **Invert** toggles, and manual **Test Action** buttons (to verify OS scroll/volume even before wiring the sensor).
- **Non-Goals:**
  - Webcam/computer-vision gesture tracking.
  - 3D yaw tracking (MPU6050 has no magnetometer).
  - Network/remote control from other devices (server binds to `127.0.0.1` only).
- **Anti-Goals:**
  - Accidental scroll/volume spam at startup or while resting flat — **Live Control** defaults to **OFF (Test Only mode)** on launch, and a neutral deadzone + cooldown + dominant-axis lock prevent erratic triggers.
  - Requiring Python or C++ native addon compilation (`node-gyp`), since Python is not installed on the laptop.

## 3. Constraints
- **Laptop OS & Runtime:** Windows with **Node.js `v24.20.0`** (`node.exe`), PowerShell / .NET `System.IO.Ports.SerialPort`, and Win32 `user32.dll`.
- **Microcontroller:** Arduino Uno (`arduino:avr:uno`), default port `COM4` (selectable in the UI if the COM port changes).
- **Port Exclusivity:** Only one app can open `COM4` at a time. If Arduino IDE's Serial Monitor is open, the app reports `COM_BUSY` cleanly instead of crashing.
- **Wiring (GY-521 / MPU6050 → Arduino Uno):**
  - `VCC` → `5V` (most GY-521 boards have an onboard regulator; otherwise `3.3V`)
  - `GND` → `GND`
  - `SDA` → `A4`
  - `SCL` → `A5`

## 4. Approaches Considered
1. **Arduino `Wire.h` Streamer + Node.js Serial/Win32 Bridge + Browser Dashboard (Selected):**
   - Uses built-in Arduino `Wire.h`, Node.js `v24.20.0` (built-in `http` + WebSocket or SSE), and a persistent PowerShell/.NET helper for `SerialPort` reading and Win32 `mouse_event` / `keybd_event`.
   - *Trade-off:* Zero external npm native builds or Python setup; clean visual checker UI; requires keeping the Node launcher running during use.
2. **Python Desktop App (`pyserial` + `pyautogui` + `Tkinter`):**
   - *Trade-off:* Requires installing Python and pip packages from scratch.
3. **Hardcoded Arduino Gesture Strings + Headless CLI Bridge:**
   - *Trade-off:* Minimal UI, making wiring checks, deadzone tuning, and zero-calibration difficult.

## 5. Architecture & Key Decisions
### A. Arduino Firmware (`firmware/mpu6050-gesture/mpu6050-gesture.ino` + `sketch.yaml`)
- Uses `Wire.h` at `400 kHz` (with fallback/timeout) to probe I2C addresses `0x68` (default) and `0x69` (`AD0` high).
- Wakes MPU6050 (`PWR_MGMT_1` = `0x00`) and reads 14 bytes (`0x3B..0x48`) every ~30 ms (~33 Hz).
- Computes complementary-filtered **pitch** and **roll** in degrees (combining accel tilt + gyro rate so brief shakes don't cause false spikes).
- Emits one JSON line per sample over `Serial` at `115200` baud:
  - When connected: `{"ok":true,"addr":"0x68","pitch":1.4,"roll":-0.8,"ax":...,"ay":...,"az":...,"gx":...,"gy":...,"gz":...}`
  - When missing/disconnected: `{"ok":false,"err":"NO_MPU6050"}` (retries I2C probe every 1 s so hot-plugging/fixing a loose wire recovers automatically).

### B. Laptop Backend (`server.mjs` + `win-bridge.ps1`)
- `server.mjs` (Node.js `v24.20.0`, zero external dependencies or optional `ws` — using built-in `http` + **Server-Sent Events (`/events`)** + `POST /api/...` requires **zero `npm install`**!):
  - Serves `public/index.html` on `http://127.0.0.1:3456`.
  - Spawns a persistent PowerShell child process (`win-bridge.ps1`) that:
    1. Opens the selected COM port (`COM4` by default) at `115200` baud and forwards incoming lines to Node stdout, reporting clear `OPEN_OK`, `COM_BUSY`, or `COM_NOT_FOUND` status.
    2. Accepts single-line commands on stdin (`SCROLL_UP`, `SCROLL_DOWN`, `VOL_UP`, `VOL_DOWN`) and invokes Win32 `user32.dll` `mouse_event(MOUSEEVENTF_WHEEL, ...)` and `keybd_event(VK_VOLUME_UP/DOWN, ...)`.
  - Runs gesture evaluation on the backend (so gestures continue working even when the browser tab is minimized or another app like Chrome/YouTube is focused!):
    - Subtracts calibrated `zeroPitch` / `zeroRoll` offsets.
    - Applies **dominant-axis lock** + configurable **deadzone** (default `18°`) + **repeat cooldown** (default `180 ms` for scroll, `220 ms` for volume).
    - Maps **Pitch** (`+` / `-`) → `SCROLL_UP` / `SCROLL_DOWN` and **Roll** (`+` / `-`) → `VOL_UP` / `VOL_DOWN` (each axis invertible in UI).
    - Only sends OS actions when `liveControl === true` (defaults to `false`).

### C. Gesture Checker Dashboard (`public/index.html`)
```
+-------------------------------------------------------------------+
| MPU6050 Gesture Checker & Controller        [ COM4 v ] [Reconnect]|
| Status: Connected (MPU6050 @ 0x68) | Mode: [ Test Only | LIVE ]   |
+---------------------------------+---------------------------------+
| Live Tilt Visualizer            | Detected Gesture                |
|        [ Up / Scroll+ ]         |                                 |
|  [Vol-]     ( o )      [Vol+]   |        >>> SCROLL UP <<<        |
|        [Down / Scroll-]         |                                 |
| Pitch: +22.4 deg | Roll: -3.1   | [ Calibrate Zero ]              |
+---------------------------------+---------------------------------+
| Controls & Tuning               | Recent Action Log & Quick Test  |
| Deadzone:   [====o-----] 18 deg | [Scroll Up] [Scroll Down]       |
| Cooldown:   [===o------] 180 ms | [Vol Up]    [Vol Down]          |
| [ ] Invert Pitch  [ ] InvertRoll| 16:35:01 TEST: SCROLL_UP (+22°) |
+-------------------------------------------------------------------+
```

### D. Left to the Builder
- Visual styling details, exact Win32 scroll wheel delta (`120` or `240` per tick), complementary filter alpha (`0.96`), and a simple `start.bat` / npm script launcher + optional upload helper script for `COM4`.
