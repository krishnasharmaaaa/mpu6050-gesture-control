const els = {
  statusBadge: document.getElementById('statusBadge'),
  portSelect: document.getElementById('portSelect'),
  reconnectBtn: document.getElementById('reconnectBtn'),
  liveToggle: document.getElementById('liveToggle'),
  modeLabel: document.getElementById('modeLabel'),
  sensorAddr: document.getElementById('sensorAddr'),
  deadzoneRing: document.getElementById('deadzoneRing'),
  tiltDot: document.getElementById('tiltDot'),
  pitchVal: document.getElementById('pitchVal'),
  rollVal: document.getElementById('rollVal'),
  rawTelemetry: document.getElementById('rawTelemetry'),
  calibrateBtn: document.getElementById('calibrateBtn'),
  gestureBanner: document.getElementById('gestureBanner'),
  deadzoneInput: document.getElementById('deadzoneInput'),
  deadzoneVal: document.getElementById('deadzoneVal'),
  scrollSensInput: document.getElementById('scrollSensInput'),
  scrollSensVal: document.getElementById('scrollSensVal'),
  volSensInput: document.getElementById('volSensInput'),
  volSensVal: document.getElementById('volSensVal'),
  smoothingInput: document.getElementById('smoothingInput'),
  smoothingVal: document.getElementById('smoothingVal'),
  scrollCdInput: document.getElementById('scrollCdInput'),
  scrollCdVal: document.getElementById('scrollCdVal'),
  volCdInput: document.getElementById('volCdInput'),
  volCdVal: document.getElementById('volCdVal'),
  proportional: document.getElementById('proportional'),
  invertPitch: document.getElementById('invertPitch'),
  invertRoll: document.getElementById('invertRoll'),
  logList: document.getElementById('logList'),
};

const GESTURE_LABELS = {
  NEUTRAL: 'NEUTRAL',
  SCROLL_UP: 'SCROLL UP',
  SCROLL_DOWN: 'SCROLL DOWN',
  VOL_UP: 'VOLUME UP',
  VOL_DOWN: 'VOLUME DOWN',
};

let lastSnapshot = null;

function appendClientError(msg) {
  const li = document.createElement('li');
  const time = new Date().toLocaleTimeString('en-GB', { hour12: false });
  li.textContent = `[${time}] UI Error: ${msg}`;
  els.logList.prepend(li);
}

async function postJson(url, body = {}) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(payload.error || `HTTP ${res.status}`);
    }
    return payload;
  } catch (err) {
    appendClientError(err.message);
    if (lastSnapshot) {
      renderConfig(lastSnapshot.config);
      renderPorts(lastSnapshot.ports, lastSnapshot.serialStatus?.port);
    }
    throw err;
  }
}

function renderPorts(ports = [], activePort = 'COM4') {
  const unique = Array.from(new Set([...(ports || []), activePort].filter(Boolean)));
  els.portSelect.innerHTML = '';
  for (const p of unique) {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = p;
    if (p === activePort) opt.selected = true;
    els.portSelect.appendChild(opt);
  }
}

function renderStatus(serialStatus, sensorStatus) {
  const s = serialStatus?.status || 'CONNECTING';
  const port = serialStatus?.port || 'COM4';
  els.statusBadge.className = 'badge';

  if (s !== 'OPEN_OK') {
    els.statusBadge.classList.add(s === 'CONNECTING' ? 'badge-warn' : 'badge-bad');
    els.statusBadge.textContent = `${port}: ${s}`;
    els.sensorAddr.textContent = serialStatus?.message || s;
    return;
  }

  if (sensorStatus?.ok) {
    els.statusBadge.classList.add('badge-ok');
    els.statusBadge.textContent = `${port} · MPU6050 @ ${sensorStatus.addr}`;
    els.sensorAddr.textContent = `I2C ${sensorStatus.addr}`;
  } else {
    els.statusBadge.classList.add('badge-warn');
    els.statusBadge.textContent = `${port} · ${sensorStatus?.err || 'NO_MPU6050'}`;
    els.sensorAddr.textContent = 'Check SDA->A4, SCL->A5';
  }
}

function renderConfig(config) {
  if (!config) return;
  els.liveToggle.checked = Boolean(config.liveControl);
  els.modeLabel.textContent = config.liveControl ? 'LIVE CONTROL' : 'Test Only';
  els.deadzoneInput.value = config.deadzoneDeg;
  els.deadzoneVal.textContent = `${config.deadzoneDeg}°`;
  const ringPct = Math.min(90, Math.max(12, (config.deadzoneDeg / 45) * 100));
  els.deadzoneRing.style.width = `${ringPct}%`;
  els.deadzoneRing.style.height = `${ringPct}%`;

  els.scrollSensInput.value = config.scrollSensitivity ?? 2;
  els.scrollSensVal.textContent = `${config.scrollSensitivity ?? 2}x`;
  els.volSensInput.value = config.volumeSensitivity ?? 1;
  els.volSensVal.textContent = `${config.volumeSensitivity ?? 1}x`;
  els.smoothingInput.value = config.smoothing ?? 0.65;
  els.smoothingVal.textContent = Number(config.smoothing ?? 0.65).toFixed(2);
  els.scrollCdInput.value = config.scrollCooldownMs;
  els.scrollCdVal.textContent = `${config.scrollCooldownMs} ms`;
  els.volCdInput.value = config.volumeCooldownMs;
  els.volCdVal.textContent = `${config.volumeCooldownMs} ms`;
  els.proportional.checked = config.proportional !== false;
  els.invertPitch.checked = Boolean(config.invertPitch);
  els.invertRoll.checked = Boolean(config.invertRoll);
}

function renderTelemetry(evaluation, sensorStatus) {
  if (!evaluation) return;
  const pitch = Number(evaluation.pitch || 0);
  const roll = Number(evaluation.roll || 0);

  els.pitchVal.textContent = `${pitch >= 0 ? '+' : ''}${pitch.toFixed(1)}°`;
  els.rollVal.textContent = `${roll >= 0 ? '+' : ''}${roll.toFixed(1)}°`;

  const xPct = 50 + Math.max(-45, Math.min(45, roll));
  const yPct = 50 - Math.max(-45, Math.min(45, pitch));
  els.tiltDot.style.left = `${xPct}%`;
  els.tiltDot.style.top = `${yPct}%`;

  const g = evaluation.gesture || 'NEUTRAL';
  const strengthText = evaluation.strength ? ` x${evaluation.strength}` : '';
  els.gestureBanner.textContent = `${GESTURE_LABELS[g] || g}${g === 'NEUTRAL' ? '' : strengthText}`;
  els.gestureBanner.className = `gesture-banner ${g === 'NEUTRAL' ? 'gesture-neutral' : 'gesture-active'}`;

  if (sensorStatus?.raw) {
    const r = sensorStatus.raw;
    els.rawTelemetry.textContent = `ax:${r.ax ?? '-'} ay:${r.ay ?? '-'} az:${r.az ?? '-'} | gx:${r.gx ?? '-'} gy:${r.gy ?? '-'} gz:${r.gz ?? '-'}`;
  } else if (sensorStatus?.err) {
    els.rawTelemetry.textContent = `Sensor status: ${sensorStatus.err}`;
  }
}

function renderLogs(logs = []) {
  els.logList.innerHTML = '';
  for (const item of logs) {
    const li = document.createElement('li');
    li.textContent = `[${item.time}] ${item.text}`;
    els.logList.appendChild(li);
  }
}

function applySnapshot(snap) {
  lastSnapshot = snap;
  renderPorts(snap.ports, snap.serialStatus?.port);
  renderStatus(snap.serialStatus, snap.sensorStatus);
  renderConfig(snap.config);
  renderTelemetry(snap.lastEvaluation, snap.sensorStatus);
  renderLogs(snap.recentLogs);
}

const events = new EventSource('/events');
events.addEventListener('snapshot', (e) => applySnapshot(JSON.parse(e.data)));
events.addEventListener('state', (e) => applySnapshot(JSON.parse(e.data)));
events.addEventListener('ports', (e) => {
  const { ports } = JSON.parse(e.data);
  renderPorts(ports, lastSnapshot?.serialStatus?.port);
});
events.addEventListener('log', (e) => {
  const { recentLogs } = JSON.parse(e.data);
  renderLogs(recentLogs);
});
events.addEventListener('telemetry', (e) => {
  const { sensorStatus, evaluation } = JSON.parse(e.data);
  if (lastSnapshot) {
    lastSnapshot.sensorStatus = sensorStatus;
    lastSnapshot.lastEvaluation = evaluation;
  }
  renderStatus(lastSnapshot?.serialStatus, sensorStatus);
  renderTelemetry(evaluation, sensorStatus);
});

els.liveToggle.addEventListener('change', () => {
  postJson('/api/config', { liveControl: els.liveToggle.checked }).catch(() => {});
});
els.deadzoneInput.addEventListener('input', () => {
  els.deadzoneVal.textContent = `${els.deadzoneInput.value}°`;
});
els.deadzoneInput.addEventListener('change', () => {
  postJson('/api/config', { deadzoneDeg: Number(els.deadzoneInput.value) }).catch(() => {});
});
els.scrollSensInput.addEventListener('input', () => {
  els.scrollSensVal.textContent = `${els.scrollSensInput.value}x`;
});
els.scrollSensInput.addEventListener('change', () => {
  postJson('/api/config', { scrollSensitivity: Number(els.scrollSensInput.value) }).catch(() => {});
});
els.volSensInput.addEventListener('input', () => {
  els.volSensVal.textContent = `${els.volSensInput.value}x`;
});
els.volSensInput.addEventListener('change', () => {
  postJson('/api/config', { volumeSensitivity: Number(els.volSensInput.value) }).catch(() => {});
});
els.smoothingInput.addEventListener('input', () => {
  els.smoothingVal.textContent = Number(els.smoothingInput.value).toFixed(2);
});
els.smoothingInput.addEventListener('change', () => {
  postJson('/api/config', { smoothing: Number(els.smoothingInput.value) }).catch(() => {});
});
els.scrollCdInput.addEventListener('input', () => {
  els.scrollCdVal.textContent = `${els.scrollCdInput.value} ms`;
});
els.scrollCdInput.addEventListener('change', () => {
  postJson('/api/config', { scrollCooldownMs: Number(els.scrollCdInput.value) }).catch(() => {});
});
els.volCdInput.addEventListener('input', () => {
  els.volCdVal.textContent = `${els.volCdInput.value} ms`;
});
els.volCdInput.addEventListener('change', () => {
  postJson('/api/config', { volumeCooldownMs: Number(els.volCdInput.value) }).catch(() => {});
});
els.proportional.addEventListener('change', () => {
  postJson('/api/config', { proportional: els.proportional.checked }).catch(() => {});
});
els.invertPitch.addEventListener('change', () => {
  postJson('/api/config', { invertPitch: els.invertPitch.checked }).catch(() => {});
});
els.invertRoll.addEventListener('change', () => {
  postJson('/api/config', { invertRoll: els.invertRoll.checked }).catch(() => {});
});
els.calibrateBtn.addEventListener('click', () => postJson('/api/calibrate').catch(() => {}));
els.portSelect.addEventListener('change', () => postJson('/api/port', { port: els.portSelect.value }).catch(() => {}));
els.reconnectBtn.addEventListener('click', () => postJson('/api/reconnect').catch(() => {}));

for (const btn of document.querySelectorAll('[data-action]')) {
  btn.addEventListener('click', () => {
    postJson('/api/test-action', { action: btn.dataset.action }).catch(() => {});
  });
}
