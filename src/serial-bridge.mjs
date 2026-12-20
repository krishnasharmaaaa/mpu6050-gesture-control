import { spawn } from 'node:child_process';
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
  let lastKnownPorts = [];
  const listeners = new Set();

  function emit(msg) {
    for (const cb of listeners) {
      cb(msg);
    }
  }

  function handleChunk(chunk) {
    stdoutBuffer += chunk.toString('utf8');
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
    const spawned = spawnFn('powershell.exe', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child = spawned;

    spawned.stdout?.on('data', handleChunk);
    spawned.stderr?.on('data', (errChunk) => {
      const text = errChunk.toString('utf8').trim();
      if (text) {
        emit({ event: 'bridge_stderr', message: text });
      }
    });
    spawned.on('exit', (code) => {
      if (child === spawned) {
        child = null;
        emit({ event: 'exit', code });
      }
    });
  }

  function stop() {
    if (!child) return;
    const target = child;
    child = null;
    try {
      target.stdin?.write('EXIT\n');
    } catch {
      // Ignore broken pipe during shutdown
    }
    target.kill();
  }

  function setPort(nextPort) {
    if (!isValidComPort(nextPort)) {
      throw new Error(`Invalid COM port: ${nextPort}`);
    }
    currentPort = nextPort.trim().toUpperCase();
    stop();
    start();
    return currentPort;
  }

  function sendAction(action) {
    if (!ACTION_SET.has(action)) {
      throw new Error(`Invalid action: ${action}`);
    }
    if (!child?.stdin?.writable) {
      return false;
    }
    child.stdin.write(`${action}\n`);
    return true;
  }

  function listPorts() {
    if (child?.stdin?.writable) {
      child.stdin.write('PORTS\n');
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
