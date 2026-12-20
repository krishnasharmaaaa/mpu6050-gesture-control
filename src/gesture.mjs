/** Default configuration for MPU6050 tilt gesture evaluation. */
export const DEFAULT_CONFIG = Object.freeze({
  deadzoneDeg: 18,
  scrollCooldownMs: 180,
  volumeCooldownMs: 220,
  invertPitch: false,
  invertRoll: false,
  liveControl: false,
});

/**
 * Parses a single newline-delimited serial JSON line from the Uno firmware.
 * @param {string} line
 * @returns {{ type: 'sample', data: object } | { type: 'sensor_error', err: string } | { type: 'invalid' }}
 */
export function parseSerialLine(line) {
  if (typeof line !== 'string') return { type: 'invalid' };
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return { type: 'invalid' };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { type: 'invalid' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { type: 'invalid' };
  }

  if (parsed.ok === false) {
    const err = typeof parsed.err === 'string' && parsed.err ? parsed.err : 'SENSOR_ERROR';
    return { type: 'sensor_error', err };
  }

  if (parsed.ok === true && Number.isFinite(parsed.pitch) && Number.isFinite(parsed.roll)) {
    return { type: 'sample', data: parsed };
  }

  return { type: 'invalid' };
}

function round2(n) {
  return Math.round(n * 100) / 100 || 0;
}

/**
 * Creates a stateful gesture evaluator with zero calibration, deadzone,
 * dominant-axis lock, per-action cooldown, and liveControl gating.
 * @param {Partial<typeof DEFAULT_CONFIG>} [initialConfig]
 */
export function createGestureEngine(initialConfig = {}) {
  const config = { ...DEFAULT_CONFIG };
  let zeroPitch = 0;
  let zeroRoll = 0;
  let lastRawPitch = 0;
  let lastRawRoll = 0;
  let lastScrollAt = -Infinity;
  let lastVolumeAt = -Infinity;
  let lastEvaluation = {
    gesture: 'NEUTRAL',
    action: null,
    pitch: 0,
    roll: 0,
    rawPitch: 0,
    rawRoll: 0,
  };

  function updateConfig(patch = {}) {
    if (!patch || typeof patch !== 'object') return { ...config };
    if (Number.isFinite(patch.deadzoneDeg)) {
      config.deadzoneDeg = Math.min(60, Math.max(3, Number(patch.deadzoneDeg)));
    }
    if (Number.isFinite(patch.scrollCooldownMs)) {
      config.scrollCooldownMs = Math.min(2000, Math.max(50, Number(patch.scrollCooldownMs)));
    }
    if (Number.isFinite(patch.volumeCooldownMs)) {
      config.volumeCooldownMs = Math.min(2000, Math.max(50, Number(patch.volumeCooldownMs)));
    }
    if (typeof patch.invertPitch === 'boolean') config.invertPitch = patch.invertPitch;
    if (typeof patch.invertRoll === 'boolean') config.invertRoll = patch.invertRoll;
    if (typeof patch.liveControl === 'boolean') config.liveControl = patch.liveControl;
    return { ...config };
  }

  updateConfig(initialConfig);

  function calibrate() {
    zeroPitch = lastRawPitch;
    zeroRoll = lastRawRoll;
    return { zeroPitch, zeroRoll };
  }

  function evaluate(sample, nowMs = Date.now()) {
    if (!sample || !Number.isFinite(sample.pitch) || !Number.isFinite(sample.roll)) {
      return {
        gesture: 'NEUTRAL',
        action: null,
        pitch: 0,
        roll: 0,
        rawPitch: lastRawPitch,
        rawRoll: lastRawRoll,
      };
    }

    lastRawPitch = sample.pitch;
    lastRawRoll = sample.roll;

    const pitch = round2((sample.pitch - zeroPitch) * (config.invertPitch ? -1 : 1));
    const roll = round2((sample.roll - zeroRoll) * (config.invertRoll ? -1 : 1));

    const absPitch = Math.abs(pitch);
    const absRoll = Math.abs(roll);
    const dz = config.deadzoneDeg;

    let gesture = 'NEUTRAL';
    if (absPitch >= dz || absRoll >= dz) {
      if (absPitch >= absRoll) {
        gesture = pitch > 0 ? 'SCROLL_UP' : 'SCROLL_DOWN';
      } else {
        gesture = roll > 0 ? 'VOL_UP' : 'VOL_DOWN';
      }
    }

    let action = null;
    if (config.liveControl && gesture !== 'NEUTRAL') {
      const isScroll = gesture === 'SCROLL_UP' || gesture === 'SCROLL_DOWN';
      if (isScroll && nowMs - lastScrollAt >= config.scrollCooldownMs) {
        lastScrollAt = nowMs;
        action = gesture;
      } else if (!isScroll && nowMs - lastVolumeAt >= config.volumeCooldownMs) {
        lastVolumeAt = nowMs;
        action = gesture;
      }
    }

    lastEvaluation = {
      gesture,
      action,
      pitch,
      roll,
      rawPitch: lastRawPitch,
      rawRoll: lastRawRoll,
    };
    return lastEvaluation;
  }

  function resetEvaluation() {
    lastEvaluation = {
      gesture: 'NEUTRAL',
      action: null,
      pitch: 0,
      roll: 0,
      rawPitch: lastRawPitch,
      rawRoll: lastRawRoll,
    };
    return lastEvaluation;
  }

  function getState() {
    return {
      config: { ...config },
      calibration: { zeroPitch, zeroRoll },
      lastEvaluation: { ...lastEvaluation },
    };
  }

  return {
    evaluate,
    calibrate,
    resetEvaluation,
    updateConfig,
    getState,
  };
}
