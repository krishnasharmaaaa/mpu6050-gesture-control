import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createSerialBridge, VALID_ACTIONS, isValidComPort } from '../src/serial-bridge.mjs';

function createMockSpawn() {
  const calls = [];
  const children = [];

  function spawnFn(cmd, args) {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.written = [];
    const origWrite = child.stdin.write.bind(child.stdin);
    child.stdin.write = (chunk, ...rest) => {
      child.written.push(chunk.toString());
      return origWrite(chunk, ...rest);
    };
    child.kill = () => {
      child.killed = true;
      child.emit('exit', 0, null);
    };
    calls.push({ cmd, args });
    children.push(child);
    return child;
  }

  return { spawnFn, calls, children };
}

describe('serial-bridge validation', () => {
  it('validates COM port names strictly', () => {
    assert.equal(isValidComPort('COM4'), true);
    assert.equal(isValidComPort('com12'), true);
    assert.equal(isValidComPort('COM4; calc.exe'), false);
    assert.equal(isValidComPort(''), false);
  });

  it('exposes the four supported OS actions', () => {
    assert.deepEqual([...VALID_ACTIONS], ['SCROLL_UP', 'SCROLL_DOWN', 'VOL_UP', 'VOL_DOWN']);
  });
});

describe('createSerialBridge', () => {
  it('forwards parsed bridge status and serial telemetry lines', () => {
    const { spawnFn, children } = createMockSpawn();
    const bridge = createSerialBridge({ port: 'COM4', baud: 115200, spawnFn });
    const messages = [];
    bridge.onMessage((msg) => messages.push(msg));
    bridge.start();

    children[0].stdout.write('{"event":"status","status":"OPEN_OK","port":"COM4","message":"Listening"}\n');
    children[0].stdout.write('{"event":"serial","line":"{\\"ok\\":true,\\"pitch\\":5,\\"roll\\":0}"}\n');
    children[0].stdout.write('{"event":"status","status":"COM_BUSY","port":"COM4","message":"Access denied"}\n');

    assert.equal(messages.length, 3);
    assert.equal(messages[0].status, 'OPEN_OK');
    assert.equal(messages[1].event, 'serial');
    assert.equal(messages[2].status, 'COM_BUSY');
    bridge.stop();
  });

  it('writes valid OS actions with optional strength to stdin and rejects unknown actions', () => {
    const { spawnFn, children } = createMockSpawn();
    const bridge = createSerialBridge({ port: 'COM4', spawnFn });
    bridge.start();

    bridge.sendAction('SCROLL_UP');
    bridge.sendAction('SCROLL_DOWN', 3);
    bridge.sendAction('VOL_UP', 2);
    bridge.sendAction('VOL_DOWN');
    assert.deepEqual(children[0].written, ['SCROLL_UP 1\n', 'SCROLL_DOWN 3\n', 'VOL_UP 2\n', 'VOL_DOWN 1\n']);
    assert.throws(() => bridge.sendAction('SHUTDOWN'), /Invalid action/);
    bridge.stop();
  });

  it('restarts bridge on setPort and rejects malformed port names', async () => {
    const { spawnFn, calls, children } = createMockSpawn();
    const bridge = createSerialBridge({ port: 'COM4', spawnFn });
    bridge.start();
    assert.equal(calls.length, 1);

    await bridge.setPort('com5');
    assert.equal(children[0].killed, true);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].args.includes('COM5'));

    await assert.rejects(() => bridge.setPort('COM4 && whoami'), /Invalid COM port/);
    await bridge.stop();
  });

  it('handles chunked stdout JSON, bridge_stderr, exit, and child/stdin errors safely', async () => {
    const { spawnFn, children } = createMockSpawn();
    const bridge = createSerialBridge({ port: 'COM4', spawnFn });
    const messages = [];
    bridge.onMessage((msg) => messages.push(msg));
    bridge.start();

    // Split JSON across two chunks
    children[0].stdout.write('{"event":"status","status":"COM_NOT_FOUND",');
    children[0].stdout.write('"port":"COM4"}\n');
    children[0].stderr.write('ps failure\n');
    children[0].stdin.emit('error', new Error('EPIPE'));
    children[0].emit('error', new Error('ENOENT'));

    assert.equal(messages.some((m) => m.event === 'status' && m.status === 'COM_NOT_FOUND'), true);
    assert.equal(messages.some((m) => m.event === 'bridge_stderr'), true);
    assert.equal(messages.some((m) => m.event === 'status' && m.status === 'BRIDGE_ERROR'), true);
    await bridge.stop();
  });

  it('awaits old process exit cleanly in setPort without COM_BUSY race', async () => {
    const { spawnFn, children } = createMockSpawn();
    const bridge = createSerialBridge({ port: 'COM4', spawnFn });
    bridge.start();

    const setPromise = bridge.setPort('COM5');
    await setPromise;
    assert.equal(children.length, 2);
    assert.equal(children[0].killed, true);
    await bridge.stop();
  });

  it('runs real win-bridge.ps1 against COM250, responds to PORTS, and exits on EXIT', async () => {
    const bridge = createSerialBridge({ port: 'COM250', baud: 115200 });
    const events = [];
    bridge.onMessage((msg) => events.push(msg));
    bridge.start();

    const waitFor = (pred, timeoutMs = 8000) => new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        const hit = events.find(pred);
        if (hit) {
          clearInterval(timer);
          resolve(hit);
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for event. Got: ${JSON.stringify(events)}`));
        }
      }, 30);
    });

    const status = await waitFor((e) => e.event === 'status');
    assert.equal(status.status, 'COM_NOT_FOUND');

    const beforeCount = events.filter((e) => e.event === 'ports').length;
    bridge.listPorts();
    await waitFor(() => events.filter((e) => e.event === 'ports').length > beforeCount);

    await bridge.stop();
    const exitEvt = await waitFor((e) => e.event === 'exit');
    assert.equal(exitEvt.code, 0);
  });
});
