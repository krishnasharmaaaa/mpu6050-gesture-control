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
    assert.deepEqual(parseSerialLine('{"ok":false}'), { type: 'sensor_error', err: 'SENSOR_ERROR' });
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
    assert.equal(DEFAULT_CONFIG.scrollSensitivity, 2);
    assert.equal(DEFAULT_CONFIG.volumeSensitivity, 1);
    assert.equal(DEFAULT_CONFIG.smoothing, 0.65);
    assert.equal(DEFAULT_CONFIG.proportional, true);
  });

  it('detects neutral inside deadzone and directional gestures outside deadzone', () => {
    const engine = createGestureEngine({ liveControl: true, smoothing: 1 });
    assert.equal(engine.evaluate({ pitch: 10, roll: -10 }, 1000).gesture, 'NEUTRAL');
    assert.equal(engine.evaluate({ pitch: 25, roll: 0 }, 1500).action, 'SCROLL_UP');
    assert.equal(engine.evaluate({ pitch: -25, roll: 0 }, 2000).action, 'SCROLL_DOWN');
    assert.equal(engine.evaluate({ pitch: 0, roll: 25 }, 2500).action, 'VOL_UP');
    assert.equal(engine.evaluate({ pitch: 0, roll: -25 }, 3000).action, 'VOL_DOWN');
  });

  it('applies dominant-axis lock when both pitch and roll exceed deadzone', () => {
    const engine = createGestureEngine({ liveControl: true, smoothing: 1 });
    const pitchDom = engine.evaluate({ pitch: 30, roll: 22 }, 1000);
    assert.equal(pitchDom.gesture, 'SCROLL_UP');
    assert.equal(pitchDom.action, 'SCROLL_UP');

    const rollDom = engine.evaluate({ pitch: 22, roll: 30 }, 1500);
    assert.equal(rollDom.gesture, 'VOL_UP');
    assert.equal(rollDom.action, 'VOL_UP');

    const negPitchDom = engine.evaluate({ pitch: -30, roll: -22 }, 2000);
    assert.equal(negPitchDom.gesture, 'SCROLL_DOWN');
    assert.equal(negPitchDom.action, 'SCROLL_DOWN');

    const tie = engine.evaluate({ pitch: 25, roll: 25 }, 2500);
    assert.equal(tie.gesture, 'SCROLL_UP');
    assert.equal(tie.action, 'SCROLL_UP');
  });

  it('handles 33 Hz sample bursts respecting scroll cooldown', () => {
    const engine = createGestureEngine({ liveControl: true });
    const firedAt = [];
    for (let i = 0; i < 10; i++) {
      const now = 1000 + i * 30;
      const res = engine.evaluate({ pitch: 28, roll: 0 }, now);
      if (res.action) firedAt.push(now);
    }
    assert.deepEqual(firedAt, [1000, 1180]);
  });

  it('suppresses OS actions when liveControl is false or inside cooldown', () => {
    const previewOnly = createGestureEngine({ liveControl: false });
    const preview = previewOnly.evaluate({ pitch: 30, roll: 0 }, 1000);
    assert.equal(preview.gesture, 'SCROLL_UP');
    assert.equal(preview.action, null);

    const live = createGestureEngine({ liveControl: true, smoothing: 1 });
    assert.equal(live.evaluate({ pitch: 25, roll: 0 }, 1000).action, 'SCROLL_UP');
    assert.equal(live.evaluate({ pitch: 25, roll: 0 }, 1100).action, null);
    assert.equal(live.evaluate({ pitch: 25, roll: 0 }, 1200).action, 'SCROLL_UP');

    assert.equal(live.evaluate({ pitch: 0, roll: 25 }, 2000).action, 'VOL_UP');
    assert.equal(live.evaluate({ pitch: 0, roll: 25 }, 2150).action, null);
    assert.equal(live.evaluate({ pitch: 0, roll: 25 }, 2250).action, 'VOL_UP');
  });

  it('supports calibrate() zeroing, axis inversion, and safe NaN handling', () => {
    const engine = createGestureEngine({ liveControl: true, smoothing: 1, invertPitch: true, invertRoll: true });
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

    const badInf = engine.evaluate({ pitch: Infinity, roll: 30 }, 2100);
    assert.equal(badInf.gesture, 'NEUTRAL');
    assert.equal(badInf.action, null);

    const badRoll = engine.evaluate({ pitch: 45, roll: Number.NaN }, 2200);
    assert.equal(badRoll.gesture, 'NEUTRAL');
    assert.equal(badRoll.rawPitch, 45);
  });

  it('applies EMA smoothing and computes proportional action strength', () => {
    const smoothed = createGestureEngine({ liveControl: true, smoothing: 0.5, scrollSensitivity: 2, proportional: true });
    const s1 = smoothed.evaluate({ pitch: 0, roll: 0 }, 1000);
    assert.equal(s1.pitch, 0);
    const s2 = smoothed.evaluate({ pitch: 40, roll: 0 }, 1200);
    assert.equal(s2.pitch, 20);
    assert.equal(s2.action, 'SCROLL_UP');
    assert.ok(s2.strength >= 2);

    const steep = smoothed.evaluate({ pitch: 80, roll: 0 }, 1500);
    assert.ok(steep.strength > s2.strength);
  });
});
