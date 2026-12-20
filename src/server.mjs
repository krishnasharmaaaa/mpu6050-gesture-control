import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGestureEngine, parseSerialLine } from './gesture.mjs';
import { createSerialBridge, isValidComPort, VALID_ACTIONS } from './serial-bridge.mjs';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const VALID_ACTION_SET = new Set(VALID_ACTIONS);
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > 16 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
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

  function addLog(kind, text) {
    const entry = {
      time: new Date().toLocaleTimeString('en-GB', { hour12: false }),
      kind,
      text,
    };
    recentLogs.unshift(entry);
    if (recentLogs.length > 40) recentLogs.length = 40;
    return entry;
  }

  function broadcast(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      res.write(frame);
    }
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

  const unsubscribe = bridge.onMessage((msg) => {
    if (msg.event === 'ports' && Array.isArray(msg.ports)) {
      ports = msg.ports;
      broadcast('ports', { ports });
      return;
    }

    if (msg.event === 'status') {
      serialStatus = {
        status: msg.status || 'UNKNOWN',
        port: msg.port || bridge.getPort(),
        message: msg.message || '',
      };
      addLog('serial', `${serialStatus.status}: ${serialStatus.message}`);
      broadcast('status', { serialStatus, recentLogs });
      return;
    }

    if (msg.event === 'serial' && typeof msg.line === 'string') {
      const parsed = parseSerialLine(msg.line);
      if (parsed.type === 'invalid') return;

      if (parsed.type === 'sensor_error') {
        const changed = sensorStatus.ok || sensorStatus.err !== parsed.err;
        sensorStatus = { ok: false, addr: null, err: parsed.err, raw: null };
        if (changed) {
          addLog('sensor', `Sensor error: ${parsed.err}`);
        }
        broadcast('telemetry', {
          sensorStatus,
          evaluation: engine.getState().lastEvaluation,
          recentLogs,
        });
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
        bridge.sendAction(evaluation.action);
        addLog('action', `LIVE ${evaluation.action} (pitch ${evaluation.pitch}°, roll ${evaluation.roll}°)`);
      }

      broadcast('telemetry', {
        sensorStatus,
        evaluation,
        recentLogs,
      });
    }
  });

  async function handleRequest(req, res) {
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
        const config = engine.updateConfig(body);
        addLog('config', `Updated config (live=${config.liveControl}, deadzone=${config.deadzoneDeg}°)`);
        broadcast('state', getSnapshot());
        return sendJson(res, 200, { config });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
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
        if (!isValidComPort(body.port)) {
          return sendJson(res, 400, { error: 'Invalid COM port name' });
        }
        const activePort = bridge.setPort(body.port);
        serialStatus = { status: 'CONNECTING', port: activePort, message: `Connecting to ${activePort}...` };
        broadcast('state', getSnapshot());
        return sendJson(res, 200, { port: activePort });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/reconnect') {
      const activePort = bridge.setPort(bridge.getPort());
      serialStatus = { status: 'CONNECTING', port: activePort, message: `Reconnecting to ${activePort}...` };
      broadcast('state', getSnapshot());
      return sendJson(res, 200, { port: activePort });
    }

    if (req.method === 'POST' && pathname === '/api/test-action') {
      try {
        const body = await readJsonBody(req);
        if (!VALID_ACTION_SET.has(body.action)) {
          return sendJson(res, 400, { error: 'Invalid action' });
        }
        const dispatched = bridge.sendAction(body.action);
        addLog('test', `Manual test: ${body.action}`);
        broadcast('state', getSnapshot());
        return sendJson(res, 200, { ok: true, action: body.action, dispatched });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'GET') {
      const fileName = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, fileName);
      if (!resolved.startsWith(PUBLIC_DIR)) {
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
        sendJson(res, 500, { error: err.message });
      }
    });
  });

  function listen() {
    return new Promise((resolve) => {
      bridge.start();
      server.listen(port, host, () => {
        const address = server.address();
        const actualPort = typeof address === 'object' && address ? address.port : port;
        resolve({ host, port: actualPort, url: `http://${host}:${actualPort}` });
      });
    });
  }

  function close() {
    unsubscribe();
    bridge.stop();
    for (const res of sseClients) {
      res.end();
    }
    sseClients.clear();
    return new Promise((resolve) => {
      server.close(() => resolve());
    });
  }

  return { listen, close, getSnapshot };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const defaultPort = process.env.ARDUINO_PORT || 'COM4';
  const bridge = createSerialBridge({ port: defaultPort, baud: 115200 });
  const app = createAppServer({ host: '127.0.0.1', port: 3456, bridge });
  const { url } = await app.listen();
  console.log(`MPU6050 Gesture Checker running at ${url} (reading ${defaultPort})`);
  process.on('SIGINT', async () => {
    await app.close();
    process.exit(0);
  });
}
