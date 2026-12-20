import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const VALID_ACTIONS = Object.freeze(['SCROLL_UP', 'SCROLL_DOWN', 'VOL_UP', 'VOL_DOWN']);

const ACTION_SET = new Set(VALID_ACTIONS);
const COM_PORT_REGEX = /^COM\d{1,3}$/i;
const DEFAULT_SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../bridge/win-bridge.ps1',
);

export function isValidComPort(port) {
  return typeof port === 'string' && COM_PORT_REGEX.test(port.trim());
}

/**
 * Wraps the persistent PowerShell .NET SerialPort + Win32 input bridge.
 */
export function createSerialBridge({
  port = 'COM4',
  baud = 115200,
  scriptPath = DEFAULT_SCRIPT_PATH,
  spawnFn = spawn,
} = {}) {
  if (!isValidComPort(port)) {
    throw new Error(`Invalid COM port: ${port}`);
  }

  let currentPort = port.trim().toUpperCase();
  let child = null;
  let stdoutBuffer = '';
  let stdoutDecoder = new StringDecoder('utf8');
  let stderrDecoder = new StringDecoder('utf8');
  let lastKnownPorts = [];
  const listeners = new Set();

  function emit(msg) {
    for (const cb of listeners) {
      cb(msg);
    }
  }

  function handleChunk(chunk) {
    const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
    stdoutBuffer += text;
    let newlineIdx = stdoutBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = stdoutBuffer.slice(0, newlineIdx).trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === 'ports' && Array.isArray(parsed.ports)) {
            lastKnownPorts = parsed.ports;
          }
          emit(parsed);
        } catch {
          // Ignore non-JSON lines on stdout
        }
      }
      newlineIdx = stdoutBuffer.indexOf('\n');
    }
  }

  function start() {
    if (child) return;
    stdoutBuffer = '';
    stdoutDecoder = new StringDecoder('utf8');
    stderrDecoder = new StringDecoder('utf8');

    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      '-Port',
      currentPort,
      '-Baud',
      String(baud),
    ];

    let spawned;
    try {
      spawned = spawnFn('powershell.exe', args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      emit({ event: 'status', status: 'BRIDGE_ERROR', port: currentPort, message: err.message });
      return;
    }

    child = spawned;

    spawned.stdout?.on('data', handleChunk);
    spawned.stderr?.on('data', (errChunk) => {
      const text = (typeof errChunk === 'string' ? errChunk : stderrDecoder.write(errChunk)).trim();
      if (text) {
        emit({ event: 'bridge_stderr', message: text });
      }
    });
    spawned.stdin?.on('error', (err) => {
      emit({ event: 'bridge_stderr', message: `stdin error: ${err.message}` });
    });
    spawned.on('error', (err) => {
      if (child === spawned) {
        child = null;
      }
      emit({ event: 'status', status: 'BRIDGE_ERROR', port: currentPort, message: err.message });
    });
    spawned.on('exit', (code) => {
      if (child === spawned) {
        child = null;
      }
      emit({ event: 'exit', code });
    });
  }

  function stop(graceMs = 600) {
    if (!child) return Promise.resolve();
    const target = child;
    child = null;

    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolve();
      };

      target.once('exit', finish);
      const killTimer = setTimeout(() => {
        try {
          target.kill();
        } catch {
          // Ignore already-dead process
        }
        finish();
      }, graceMs);

      try {
        if (target.stdin?.writable) {
          target.stdin.write('EXIT\n');
          target.stdin.end();
        } else {
          target.kill();
        }
      } catch {
        target.kill();
      }
    });
  }

  async function setPort(nextPort) {
    if (!isValidComPort(nextPort)) {
      throw new Error(`Invalid COM port: ${nextPort}`);
    }
    currentPort = nextPort.trim().toUpperCase();
    await stop();
    start();
    return currentPort;
  }

  function sendAction(action, strength = 1) {
    if (!ACTION_SET.has(action)) {
      throw new Error(`Invalid action: ${action}`);
    }
    const safeStrength = Number.isFinite(strength) ? Math.min(5, Math.max(1, Math.round(strength))) : 1;
    if (!child?.stdin?.writable) {
      return false;
    }
    try {
      child.stdin.write(`${action} ${safeStrength}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function listPorts() {
    if (child?.stdin?.writable) {
      try {
        child.stdin.write('PORTS\n');
      } catch {
        // Ignore write error if closing
      }
    }
    return [...lastKnownPorts];
  }

  function onMessage(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  return {
    start,
    stop,
    setPort,
    sendAction,
    listPorts,
    onMessage,
    getPort: () => currentPort,
  };
}
