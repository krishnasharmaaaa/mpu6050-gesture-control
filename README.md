# MPU6050 Gesture Control

Tilt an MPU6050 sensor to scroll and change the volume on a Windows laptop. An Arduino Uno streams pitch and roll over serial, a small Node.js server turns tilt into scroll and volume actions through PowerShell, and a local dashboard lets you watch the sensor, tune the thresholds, and test the actions.

No cloud service, no npm dependencies, and no Arduino libraries beyond the built-in `Wire.h`.

![Tilting the sensor to scroll the Spotify web player](assets/demo.gif)

*The sensor in hand scrolling youtube's home feed on the laptop running the bridge.*

## What it does

- Reads an MPU6050 over I2C and streams filtered pitch and roll at 50 Hz as JSON lines over USB serial.
- Maps tilt to four Windows actions: `SCROLL_UP`, `SCROLL_DOWN`, `VOL_UP`, `VOL_DOWN`.
- Shows a live tilt visualiser, the current gesture, and raw accelerometer/gyro values in the browser.
- Lets you tune the deadzone, sensitivity, smoothing and cooldowns while it runs, and calibrate the neutral position with one click.
- Defaults to **Test Only** mode, so nothing touches your OS until you switch **Live Control** on.

## Hardware

| Part | Notes |
| --- | --- |
| Arduino Uno | The sketch targets `arduino:avr:uno` |
| MPU6050 breakout (GY-521 or similar) | Any board that answers on I2C `0x68` or `0x69` |
| 4 jumper wires | The sensor needs only four connections |
| USB cable | Serial runs at 115200 baud over the Uno's USB port |

The firmware talks to the sensor with plain `Wire.h`, so no library install is needed. Boards on `0x69` (AD0 pulled high) are detected too: the sketch probes `0x68` first, then `0x69`.

## Wiring

| MPU6050 pin | Arduino Uno pin |
| --- | --- |
| VCC | 5V |
| GND | GND |
| SDA | A4 |
| SCL | A5 |

`A4` and `A5` are the Uno's hardware I2C pins. Most GY-521 boards have an onboard regulator and are happy on 5V; a bare sensor without one wants `3.3V` on VCC instead. The dashboard repeats this wiring table under the visualiser, so you can check it without opening the sketch.

## How it works

```
MPU6050 --I2C--> Arduino Uno --USB serial (115200, JSON lines)--> win-bridge.ps1
                                                                        |
                                                                  stdout (JSON)
                                                                        |
                                                                  server.mjs --> browser dashboard (SSE)
                                                                        |
                                                                  stdin ("SCROLL_UP 2")
                                                                        |
                                                                  user32.dll mouse_event / keybd_event
```

**Firmware** (`firmware/mpu6050-gesture/mpu6050-gesture.ino`) configures the sensor once, then samples every 20 ms. Each sample is turned into pitch and roll with a complementary filter: the accelerometer gives the absolute tilt angle, the gyro rate is integrated for short-term motion, and the two are blended with a weight of 0.90 towards the gyro. Gyro bias is measured at boot from 25 samples and refined slowly while the sensor is still, so drift stays small without reflashing.

**Bridge** (`bridge/win-bridge.ps1`) is a persistent PowerShell process. It opens the COM port with .NET's `SerialPort`, prints each incoming line as JSON on stdout, and reads single-line commands from stdin. Scrolling calls `mouse_event` with `MOUSEEVENTF_WHEEL`; volume calls `keybd_event` with the volume virtual keys. Both are Win32 calls, so this part is Windows only.

**Server** (`src/server.mjs`) owns the gesture logic. It spawns the bridge, parses the firmware's JSON lines, feeds them to the gesture engine, and pushes state to the dashboard over Server-Sent Events. Evaluation happens in Node rather than in the browser, so gestures keep working while another window has focus.

**Dashboard** (`public/`) is plain HTML, CSS and JavaScript served by the same server. It holds an `EventSource` on `/events` and posts changes to the `/api/*` endpoints.

## Setup

You need Windows for the scroll and volume side, an Arduino IDE or the Arduino CLI to flash the Uno, and Node.js 18 or newer (this was built on v24.20.0). The server uses ES modules and top-level `await`, and the tests run on the built-in `node --test`. There are no npm dependencies, so there is no `npm install` step.

1. **Wire the sensor** as in the table above, with the Uno unplugged.
2. **Flash the firmware.** Open `firmware/mpu6050-gesture/mpu6050-gesture.ino` in the Arduino IDE, select Arduino Uno and the right port, and upload. The bundled `sketch.yaml` pins `arduino:avr:uno` and `COM4` if you use the Arduino CLI. The built-in LED turns on once the sensor is streaming.
3. **Close the Serial Monitor.** Only one program can hold a COM port, so the bridge reports `COM_BUSY` if the IDE still has it open.
4. **Start the server.** On Windows, double-click `start.bat`, which opens `http://127.0.0.1:3456` and runs the server. Or run it yourself:

   ```
   node src/server.mjs
   ```

   There is nothing to install: the project has no dependencies.

5. **Pick the port.** If your Uno is not on `COM4`, choose it in the dashboard's port dropdown, or set `ARDUINO_PORT` before starting:

   ```
   set ARDUINO_PORT=COM7
   node src/server.mjs
   ```

   `PORT` overrides the HTTP port if 3456 is taken.

6. **Calibrate and switch on.** Hold the sensor in the position you want to mean "neutral" and press **Calibrate Zero**. Then turn on **Live Control**. Until you do, the dashboard shows detected gestures but sends nothing to Windows.

## The tuning dashboard

The status badge shows the port and whether the sensor answered, for example `COM4 · MPU6050 @ 0x68`. Below it are the tilt visualiser, the detected gesture and the raw `ax/ay/az/gx/gy/gz` values, and a running activity log of serial, sensor, config and action events.

| Control | Default | Range | What it changes |
| --- | --- | --- | --- |
| Live Control | off | on/off | When off, gestures are detected and displayed but no OS action is sent |
| Calibrate Zero | - | button | Takes the current reading as 0° pitch and 0° roll and resets the smoothing filter |
| Tilt Threshold (Deadzone) | 18° | 3–60° | How far you must tilt past neutral before a gesture registers |
| Scroll Sensitivity | 2x | 1–5 | Base scroll strength |
| Volume Sensitivity | 1x | 1–5 | Base volume strength |
| Sensor Smoothing | 0.65 | 0.1–1.0 | Weight given to the newest sample; higher reacts faster, lower is calmer |
| Scroll Cooldown | 180 ms | 50–2000 ms | Minimum gap between scroll actions |
| Volume Cooldown | 220 ms | 50–2000 ms | Minimum gap between volume actions |
| Proportional Tilt Speed | on | on/off | When on, tilting further increases strength by one step per 14° past the deadzone, up to 5 |
| Invert Pitch (Scroll) | off | on/off | Flips scroll direction |
| Invert Roll (Volume) | off | on/off | Flips volume direction |
| Manual Windows Action Test | - | four buttons | Sends scroll up/down and volume up/down directly, to prove the OS side works before the sensor is trusted |

All of these apply immediately; nothing is written to disk, so a restart returns to the defaults in `src/gesture.mjs`.

## Gesture mapping

| Tilt | Gesture | Windows action |
| --- | --- | --- |
| Pitch past the deadzone, positive | `SCROLL_UP` | Scroll wheel up, 120 units × strength |
| Pitch past the deadzone, negative | `SCROLL_DOWN` | Scroll wheel down, 120 units × strength |
| Roll past the deadzone, positive | `VOL_UP` | Volume up key, pressed strength times |
| Roll past the deadzone, negative | `VOL_DOWN` | Volume down key, pressed strength times |
| Both axes past the deadzone | whichever is larger | Pitch wins a tie |

Strength is the axis's base sensitivity, plus the proportional bonus when it is enabled, clamped to 1–5. A gesture repeats no faster than its cooldown, which is what stops a held tilt from turning into a hundred scroll events.

## Calibration

The firmware calibrates the gyro on every boot: it averages 25 readings while the sensor sits still and treats that average as the zero rate. If fewer than 10 readings succeed, it retries rather than starting with a bad bias.

The neutral angle is separate and belongs to the dashboard. Press **Calibrate Zero** with the sensor in the position you want to be flat. That stores the current pitch and roll as the new zero, and every gesture is measured relative to it. Recalibrate whenever you remount the sensor or move to a different hand position; a mounting angle of 20° with an 18° deadzone will otherwise scroll on its own.

## Serial protocol

The firmware writes one JSON object per line:

```json
{"ok":true,"addr":"0x68","pitch":1.42,"roll":-0.87,"ax":0.01,"ay":-0.02,"az":0.99,"gx":0.4,"gy":-0.1,"gz":0.0}
```

When the sensor is missing or drops off the bus it writes a diagnostic instead, once per second, and keeps probing so a loose wire can be fixed without a reset:

```json
{"ok":false,"err":"NO_MPU6050 (I2C:0x68)"}
```

The parenthesised part lists every I2C address that answered, `no I2C devices` when nothing did, or `I2C_BUS_TIMEOUT` when the bus itself is stuck. The server turns these into the sensor status shown in the dashboard.

The Node side writes commands to the bridge's stdin, one per line: `SCROLL_UP 2`, `SCROLL_DOWN 1`, `VOL_UP 3`, `VOL_DOWN 1`, plus `PORTS` to list available serial ports and `EXIT` to shut down.

## HTTP API

The server binds to `127.0.0.1` only, checks the `Host` and `Origin` headers, requires `application/json`, and caps request bodies at 16 KB.

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/` | GET | Dashboard |
| `/events` | GET | Server-Sent Events: `snapshot`, `state`, `telemetry`, `ports`, `log` |
| `/api/state` | GET | Current config, calibration, evaluation, serial and sensor status, recent logs |
| `/api/ports` | GET | Serial ports the bridge can see |
| `/api/config` | POST | Patch any config field, validated by type |
| `/api/calibrate` | POST | Zero the current tilt |
| `/api/port` | POST | Switch COM port and restart the bridge |
| `/api/reconnect` | POST | Restart the bridge on the current port |
| `/api/test-action` | POST | Send one action with an optional strength |

## Tests

```
npm test
```

That runs `node --test` over `tests/`, which covers the gesture engine (deadzone, dominant axis, cooldowns, smoothing, proportional strength, calibration, bad input), the serial bridge (COM port validation, chunked JSON parsing, command writing, port switching, child process failures), and the HTTP server (config validation, calibration, live gating, Host/Origin and Content-Type checks, path traversal, SSE streaming).

Most tests use a mock bridge and a mock child process, so they need no hardware. One test in `tests/serial-bridge.test.mjs` spawns the real `win-bridge.ps1` against `COM250` and expects `COM_NOT_FOUND`; it needs Windows and PowerShell, and will fail elsewhere. The HTTP tests bind to port 0, so a running dashboard does not conflict with them.

## Project structure

```
mpu6050-gesture-control/
├── bridge/
│   └── win-bridge.ps1                  PowerShell serial + Win32 input bridge
├── docs/
│   ├── 2026-12-20-mpu6050-gesture-control-design.md
│   └── superpowers/plans/
│       └── 2026-12-20-mpu6050-gesture-control.md
├── firmware/mpu6050-gesture/
│   ├── mpu6050-gesture.ino             I2C driver, complementary filter, JSON output
│   └── sketch.yaml                     Arduino CLI board and port
├── public/
│   ├── index.html                      Dashboard markup
│   ├── app.js                          SSE client and control wiring
│   └── styles.css
├── src/
│   ├── gesture.mjs                     Deadzone, smoothing, cooldowns, gesture mapping
│   ├── serial-bridge.mjs               Spawns and talks to win-bridge.ps1
│   └── server.mjs                      HTTP server, SSE, REST API
├── tests/
│   ├── gesture.test.mjs
│   ├── serial-bridge.test.mjs
│   └── server.test.mjs
├── package.json
└── start.bat
```

## Troubleshooting

**`COM_BUSY`** - the port is open somewhere else, almost always the Arduino IDE's Serial Monitor. Close that tab and press **Reconnect**.

**`COM_NOT_FOUND`** - the selected port is not on this PC. Unplug and replug the Uno, check the port dropdown, and set `ARDUINO_PORT` if you would rather not pick it each time.

**`NO_MPU6050` with `no I2C devices`** - the sensor is not answering at all. Check VCC and GND first, then swap SDA and SCL; reversed data lines are the most common mistake. The dashboard shows the same hint.

**`NO_MPU6050` with an address listed** - something answered but not at `0x68` or `0x69`. The address in brackets tells you what did, which usually means a different sensor or a wiring fault rather than a dead board.

**`I2C_BUS_TIMEOUT`** - the bus is being held low, typically a short between SDA/SCL or a missing pull-up. Disconnect the sensor and confirm the firmware reports no devices.

**Values move but nothing happens on screen** - **Live Control** is off, or the tilt is inside the deadzone. Watch the gesture banner: if it says `NEUTRAL`, the deadzone is doing its job. Try the manual test buttons to confirm the OS side independently.

**It scrolls on its own while resting** - calibrate with the sensor in its resting position, and raise the deadzone if it still fires.

**`powershell.exe` not found** - the bridge is Windows only. The firmware and the tests that do not spawn PowerShell still run elsewhere, but scroll and volume need Windows.

**Port 3456 already in use** - start with a different HTTP port, for example `set PORT=4000`.

## Design notes

`docs/2026-12-20-mpu6050-gesture-control-design.md` records the original intent, the alternatives that were rejected (a Python desktop app, a headless CLI), and the reasoning behind the PowerShell bridge and the server-side gesture evaluation.
