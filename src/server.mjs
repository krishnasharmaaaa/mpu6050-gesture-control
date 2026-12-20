import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGestureEngine, parseSerialLine } from './gesture.mjs';
import { createSerialBridge, isValidComPort, VALID_ACTIONS } from './serial-bridge.mjs';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const VALID_ACTION_SET = new Set(VALID_ACTIONS);
const MAX_BODY_BYTES = 16 * 1024;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      return reject(new HttpError(415, 'Content-Type must be application/json'));
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        fail(new HttpError(413, 'Payload too large'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        settled = true;
        return resolve({});
      }
      try {
        const parsed = JSON.parse(raw);
        settled = true;
        resolve(parsed);
      } catch {
        fail(new HttpError(400, 'Invalid JSON'));
      }
    });

    req.on('error', (err) => fail(new HttpError(400, err.message)));
  });
}

function sendJson(res, status, payload) {
  const headers = { 'content-type': 'application/json; charset=utf-8' };
  if (status === 413) headers.connection = 'close';
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function isAllowedOriginAndHost(req) {
  const hostHeader = String(req.headers.host || '').toLowerCase();
  const hostname = hostHeader.split(':')[0];
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    return false;
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).hostname.toLowerCase();
      if (originHost !== '127.0.0.1' && originHost !== 'localhost') {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function validateConfigPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  const numFields = [
    'deadzoneDeg',
    'scrollCooldownMs',
    'volumeCooldownMs',
    'scrollSensitivity',
    'volumeSensitivity',
    'smoothing',
  ];
  for (const field of numFields) {
    if (field in body && (typeof body[field] !== 'number' || !Number.isFinite(body[field]))) {
      throw new HttpError(400, `${field} must be a finite number`);
    }
  }
  const boolFields = ['invertPitch', 'invertRoll', 'liveControl', 'proportional'];
  for (const field of boolFields) {
    if (field in body && typeof body[field] !== 'boolean') {
      throw new HttpError(400, `${field} must be a boolean`);
    }
  }
}

/**
 * Creates the HTTP + SSE Gesture Checker server wired to a serial bridge and gesture engine.
 */
export function createAppServer({
  host = '127.0.0.1',
  port = 3456,
  bridge,
  engine = createGestureEngine(),
} = {}) {
  const sseClients = new Set();
  const recentLogs = [];
  let ports = bridge.listPorts();
  let serialStatus = {
    status: 'CONNECTING',
    port: bridge.getPort(),
    message: `Connecting to ${bridge.getPort()}...`,
  };
  let sensorStatus = {
    ok: false,
    addr: null,
    err: 'WAITING_FOR_DATA',
    raw: null,
  };

  function broadcast(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      if (!res.destroyed && !res.writableEnded) {
        res.write(frame);
      }
    }
  }

  function addLog(kind, text) {
    const entry = {
      time: new Date().toLocaleTimeString('en-GB', { hour12: false }),
      kind,
      text,
    };
    recentLogs.unshift(entry);
    if (recentLogs.length > 40) recentLogs.length = 40;
    broadcast('log', { entry, recentLogs });
    return entry;
  }

  function getSnapshot() {
    const { config, calibration, lastEvaluation } = engine.getState();
    return {
      config,
      calibration,
      lastEvaluation,
      serialStatus,
      sensorStatus,
      ports,
      recentLogs,
    };
  }

  function resetSensorState(errCode) {
    sensorStatus = { ok: false, addr: null, err: errCode, raw: null };
    return engine.resetEvaluation();
  }

  const unsubscribe = bridge.onMessage((msg) => {
    if (msg.event === 'ports' && Array.isArray(msg.ports)) {
      ports = msg.ports;
      broadcast('ports', { ports });
      return;
    }

    if (msg.event === 'bridge_stderr' && typeof msg.message === 'string') {
      addLog('error', `Bridge: ${msg.message}`);
      return;
    }

    if (msg.event === 'exit') {
      serialStatus = {
        status: 'BRIDGE_EXITED',
        port: bridge.getPort(),
        message: `Serial bridge exited (code ${msg.code ?? 'unknown'}). Click Reconnect.`,
      };
      resetSensorState('BRIDGE_EXITED');
      addLog('serial', serialStatus.message);
      broadcast('state', getSnapshot());
      return;
    }

    if (msg.event === 'status') {
      serialStatus = {
        status: msg.status || 'UNKNOWN',
        port: msg.port || bridge.getPort(),
        message: msg.message || '',
      };
      if (serialStatus.status !== 'OPEN_OK') {
        resetSensorState(serialStatus.status);
      }
      addLog('serial', `${serialStatus.status}: ${serialStatus.message}`);
      broadcast('state', getSnapshot());
      return;
    }

    if (msg.event === 'serial' && typeof msg.line === 'string') {
      const parsed = parseSerialLine(msg.line);
      if (parsed.type === 'invalid') return;

      if (parsed.type === 'sensor_error') {
        const changed = sensorStatus.ok || sensorStatus.err !== parsed.err;
        const evaluation = resetSensorState(parsed.err);
        if (changed) {
          addLog('sensor', `Sensor error: ${parsed.err}`);
        }
        broadcast('telemetry', { sensorStatus, evaluation });
        return;
      }

      const evaluation = engine.evaluate(parsed.data, Date.now());
      sensorStatus = {
        ok: true,
        addr: parsed.data.addr || '0x68',
        err: null,
        raw: parsed.data,
      };

      if (evaluation.action) {
        const strength = evaluation.strength || 1;
        const sent = bridge.sendAction(evaluation.action, strength);
        if (sent) {
          addLog('action', `LIVE ${evaluation.action} x${strength} (pitch ${evaluation.pitch}°, roll ${evaluation.roll}°)`);
        }
      }

      broadcast('telemetry', { sensorStatus, evaluation });
    }
  });

  async function handleRequest(req, res) {
    if (!isAllowedOriginAndHost(req)) {
      return sendJson(res, 403, { error: 'Forbidden host or origin' });
    }

    const reqUrl = new URL(req.url || '/', `http://${host}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'GET' && pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify(getSnapshot())}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      return sendJson(res, 200, getSnapshot());
    }

    if (req.method === 'GET' && pathname === '/api/ports') {
      ports = bridge.listPorts();
      return sendJson(res, 200, { ports });
    }

    if (req.method === 'POST' && pathname === '/api/config') {
      try {
        const body = await readJsonBody(req);
        validateConfigPatch(body);
        const config = engine.updateConfig(body);
        addLog('config', `Updated config (live=${config.liveControl}, deadzone=${config.deadzoneDeg}°)`);
        broadcast('state', getSnapshot());
        return sendJson(res, 200, { config });
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/calibrate') {
      const calibration = engine.calibrate();
      addLog('config', `Calibrated zero (pitch=${calibration.zeroPitch}°, roll=${calibration.zeroRoll}°)`);
      broadcast('state', getSnapshot());
      return sendJson(res, 200, { calibration });
    }

    if (req.method === 'POST' && pathname === '/api/port') {
      try {
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || !isValidComPort(body.port)) {
          return sendJson(res, 400, { error: 'Invalid COM port name' });
        }
        const activePort = await bridge.setPort(body.port);
        serialStatus = { status: 'CONNECTING', port: activePort, message: `Connecting to ${activePort}...` };
        resetSensorState('WAITING_FOR_DATA');
        broadcast('state', getSnapshot());
        return sendJson(res, 200, { port: activePort });
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/reconnect') {
      const activePort = await bridge.setPort(bridge.getPort());
      serialStatus = { status: 'CONNECTING', port: activePort, message: `Reconnecting to ${activePort}...` };
      resetSensorState('WAITING_FOR_DATA');
      broadcast('state', getSnapshot());
      return sendJson(res, 200, { port: activePort });
    }

    if (req.method === 'POST' && pathname === '/api/test-action') {
      try {
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || !VALID_ACTION_SET.has(body.action)) {
          return sendJson(res, 400, { error: 'Invalid action' });
        }
        const strength = typeof body.strength === 'number' && Number.isFinite(body.strength)
          ? Math.min(5, Math.max(1, Math.round(body.strength)))
          : 1;
        const dispatched = bridge.sendAction(body.action, strength);
        addLog('test', `Manual test: ${body.action} x${strength}`);
        return sendJson(res, 200, { ok: true, action: body.action, strength, dispatched });
      } catch (err) {
        return sendJson(res, err.status || 400, { error: err.message });
      }
    }

    if (req.method === 'GET') {
      const fileName = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, fileName);
      const rel = path.relative(PUBLIC_DIR, resolved);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        return sendJson(res, 403, { error: 'Forbidden' });
      }
      try {
        const content = await fs.readFile(resolved);
        const ext = path.extname(resolved);
        res.writeHead(200, { 'content-type': MIME_TYPES[ext] || 'application/octet-stream' });
        return res.end(content);
      } catch {
        return sendJson(res, 404, { error: 'Not found' });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, err.status || 500, { error: err.message });
      }
    });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', (err) => {
        bridge.stop();
        reject(err);
      });
      bridge.start();
      server.listen(port, host, () => {
        const address = server.address();
        const actualPort = typeof address === 'object' && address ? address.port : port;
        resolve({ host, port: actualPort, url: `http://${host}:${actualPort}` });
      });
    });
  }

  async function close() {
    unsubscribe();
    for (const res of sseClients) {
      res.end();
    }
    sseClients.clear();
    await bridge.stop();
    return new Promise((resolve) => {
      server.close(() => resolve());
    });
  }

  return { listen, close, getSnapshot };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const defaultPort = process.env.ARDUINO_PORT || 'COM4';
  const httpPort = Number(process.env.PORT || 3456);
  const bridge = createSerialBridge({ port: defaultPort, baud: 115200 });
  const app = createAppServer({ host: '127.0.0.1', port: httpPort, bridge });
  const { url } = await app.listen();
  console.log(`MPU6050 Gesture Checker running at ${url} (reading ${defaultPort})`);
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
