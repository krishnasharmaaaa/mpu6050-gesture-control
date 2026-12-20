import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, parseSerialLine, createGestureEngine } from '../src/gesture.mjs';

describe('parseSerialLine', () => {
  it('parses valid MPU6050 sample JSON', () => {
    const res = parseSerialLine('{"ok":true,"addr":"0x68","pitch":12.5,"roll":-4.2,"ax":0.1,"ay":-0.1,"az":0.98,"gx":1,"gy":2,"gz":0}');
    assert.equal(res.type, 'sample');
    assert.equal(res.data.addr, '0x68');
    assert.equal(res.data.pitch, 12.5);
    assert.equal(res.data.roll, -4.2);
  });

  it('parses NO_MPU6050 sensor error lines', () => {
    const res = parseSerialLine('{"ok":false,"err":"NO_MPU6050"}');
    assert.deepEqual(res, { type: 'sensor_error', err: 'NO_MPU6050' });
  });

  it('returns invalid for partial, malformed, or non-finite lines', () => {
    assert.deepEqual(parseSerialLine(''), { type: 'invalid' });
    assert.deepEqual(parseSerialLine('{"ok":true,"pitch":'), { type: 'invalid' });
    assert.deepEqual(parseSerialLine('{"ok":true,"pitch":"bad","roll":0}'), { type: 'invalid' });
    assert.deepEqual(parseSerialLine('{"ok":true,"pitch":1e999,"roll":0}'), { type: 'invalid' });
  });
});

describe('createGestureEngine', () => {
  it('starts with safe defaults including liveControl false', () => {
    const engine = createGestureEngine();
    const state = engine.getState();
    assert.equal(state.config.liveControl, false);
    assert.equal(state.config.deadzoneDeg, DEFAULT_CONFIG.deadzoneDeg);
    assert.equal(DEFAULT_CONFIG.deadzoneDeg, 18);
    assert.equal(DEFAULT_CONFIG.scrollCooldownMs, 180);
    assert.equal(DEFAULT_CONFIG.volumeCooldownMs, 220);
  });

  it('detects neutral inside deadzone and directional gestures outside deadzone', () => {
    const engine = createGestureEngine({ liveControl: true });
    assert.equal(engine.evaluate({ pitch: 10, roll: -10 }, 1000).gesture, 'NEUTRAL');
    assert.equal(engine.evaluate({ pitch: 25, roll: 0 }, 1500).action, 'SCROLL_UP');
    assert.equal(engine.evaluate({ pitch: -25, roll: 0 }, 2000).action, 'SCROLL_DOWN');
    assert.equal(engine.evaluate({ pitch: 0, roll: 25 }, 2500).action, 'VOL_UP');
    assert.equal(engine.evaluate({ pitch: 0, roll: -25 }, 3000).action, 'VOL_DOWN');
  });

  it('applies dominant-axis lock when both pitch and roll exceed deadzone', () => {
    const engine = createGestureEngine({ liveControl: true });
    const res = engine.evaluate({ pitch: 30, roll: 22 }, 1000);
    assert.equal(res.gesture, 'SCROLL_UP');
    assert.equal(res.action, 'SCROLL_UP');
  });

  it('suppresses OS actions when liveControl is false or inside cooldown', () => {
    const previewOnly = createGestureEngine({ liveControl: false });
    const preview = previewOnly.evaluate({ pitch: 30, roll: 0 }, 1000);
    assert.equal(preview.gesture, 'SCROLL_UP');
    assert.equal(preview.action, null);

    const live = createGestureEngine({ liveControl: true });
    assert.equal(live.evaluate({ pitch: 25, roll: 0 }, 1000).action, 'SCROLL_UP');
    assert.equal(live.evaluate({ pitch: 25, roll: 0 }, 1100).action, null);
    assert.equal(live.evaluate({ pitch: 25, roll: 0 }, 1200).action, 'SCROLL_UP');

    assert.equal(live.evaluate({ pitch: 0, roll: 25 }, 2000).action, 'VOL_UP');
    assert.equal(live.evaluate({ pitch: 0, roll: 25 }, 2150).action, null);
    assert.equal(live.evaluate({ pitch: 0, roll: 25 }, 2250).action, 'VOL_UP');
  });

  it('supports calibrate() zeroing, axis inversion, and safe NaN handling', () => {
    const engine = createGestureEngine({ liveControl: true, invertPitch: true, invertRoll: true });
    engine.evaluate({ pitch: 20, roll: -10 }, 1000);
    engine.calibrate();

    const neutralAfterCal = engine.evaluate({ pitch: 20, roll: -10 }, 1300);
    assert.equal(neutralAfterCal.gesture, 'NEUTRAL');
    assert.equal(neutralAfterCal.pitch, 0);
    assert.equal(neutralAfterCal.roll, 0);

    const tilted = engine.evaluate({ pitch: 45, roll: -10 }, 1600);
    assert.equal(tilted.gesture, 'SCROLL_DOWN'); // +25 inverted -> SCROLL_DOWN
    assert.equal(tilted.action, 'SCROLL_DOWN');

    const bad = engine.evaluate({ pitch: Number.NaN, roll: 30 }, 2000);
    assert.equal(bad.gesture, 'NEUTRAL');
    assert.equal(bad.action, null);
  });
});
