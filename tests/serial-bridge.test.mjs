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

  it('writes valid OS actions to stdin and rejects unknown actions', () => {
    const { spawnFn, children } = createMockSpawn();
    const bridge = createSerialBridge({ port: 'COM4', spawnFn });
    bridge.start();

    bridge.sendAction('SCROLL_UP');
    bridge.sendAction('VOL_DOWN');
    assert.deepEqual(children[0].written, ['SCROLL_UP\n', 'VOL_DOWN\n']);
    assert.throws(() => bridge.sendAction('SHUTDOWN'), /Invalid action/);
    bridge.stop();
  });

  it('restarts bridge on setPort and rejects malformed port names', () => {
    const { spawnFn, calls, children } = createMockSpawn();
    const bridge = createSerialBridge({ port: 'COM4', spawnFn });
    bridge.start();
    assert.equal(calls.length, 1);

    bridge.setPort('com5');
    assert.equal(children[0].killed, true);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].args.includes('COM5'));

    assert.throws(() => bridge.setPort('COM4 && whoami'), /Invalid COM port/);
    bridge.stop();
  });
});
