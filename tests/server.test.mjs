import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createGestureEngine } from '../src/gesture.mjs';
import { createAppServer } from '../src/server.mjs';

function createMockBridge() {
  const listeners = new Set();
  const sentActions = [];
  let port = 'COM4';
  const ports = ['COM4'];

  return {
    sentActions,
    start() {},
    stop() {},
    getPort: () => port,
    setPort(nextPort) {
      if (!/^COM\d{1,3}$/i.test(nextPort)) throw new Error(`Invalid COM port: ${nextPort}`);
      port = nextPort.toUpperCase();
      return port;
    },
    sendAction(action) {
      sentActions.push(action);
      return true;
    },
    listPorts: () => [...ports],
    onMessage(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    emitMock(msg) {
      for (const cb of listeners) cb(msg);
    },
  };
}

describe('createAppServer', () => {
  let activeServer = null;

  afterEach(async () => {
    if (activeServer) {
      await activeServer.close();
      activeServer = null;
    }
  });

  it('serves dashboard HTML and initial safe state', async () => {
    const bridge = createMockBridge();
    const engine = createGestureEngine();
    activeServer = createAppServer({ host: '127.0.0.1', port: 0, bridge, engine });
    const { url } = await activeServer.listen();

    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /text\/html/);
    const html = await htmlRes.text();
    assert.match(html, /MPU6050 Gesture Checker/);

    const stateRes = await fetch(`${url}/api/state`);
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.equal(state.config.liveControl, false);
    assert.equal(state.config.deadzoneDeg, 18);
  });

  it('updates config, calibrates zero, and gates OS actions on liveControl', async () => {
    const bridge = createMockBridge();
    const engine = createGestureEngine();
    activeServer = createAppServer({ host: '127.0.0.1', port: 0, bridge, engine });
    const { url } = await activeServer.listen();

    // Test Only mode (liveControl=false) must NOT dispatch OS actions
    bridge.emitMock({
      event: 'serial',
      line: '{"ok":true,"addr":"0x68","pitch":25,"roll":0,"ax":0,"ay":0,"az":1,"gx":0,"gy":0,"gz":0}',
    });
    assert.equal(bridge.sentActions.length, 0);

    // Calibrate zeros current pitch=25
    const calRes = await fetch(`${url}/api/calibrate`, { method: 'POST' });
    assert.equal(calRes.status, 200);

    // Enable liveControl
    const cfgRes = await fetch(`${url}/api/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ liveControl: true, deadzoneDeg: 15 }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = await cfgRes.json();
    assert.equal(cfgJson.config.liveControl, true);
    assert.equal(cfgJson.config.deadzoneDeg, 15);

    // Pitch=25 is now 0 relative to calibration -> no action
    bridge.emitMock({
      event: 'serial',
      line: '{"ok":true,"addr":"0x68","pitch":25,"roll":0}',
    });
    assert.equal(bridge.sentActions.length, 0);

    // Pitch=45 -> +20 relative -> triggers SCROLL_UP
    bridge.emitMock({
      event: 'serial',
      line: '{"ok":true,"addr":"0x68","pitch":45,"roll":0}',
    });
    assert.deepEqual(bridge.sentActions, ['SCROLL_UP']);
  });

  it('validates /api/port and /api/test-action inputs cleanly', async () => {
    const bridge = createMockBridge();
    const engine = createGestureEngine();
    activeServer = createAppServer({ host: '127.0.0.1', port: 0, bridge, engine });
    const { url } = await activeServer.listen();

    const badPort = await fetch(`${url}/api/port`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ port: 'BAD_PORT' }),
    });
    assert.equal(badPort.status, 400);

    const goodPort = await fetch(`${url}/api/port`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ port: 'COM7' }),
    });
    assert.equal(goodPort.status, 200);
    assert.equal(bridge.getPort(), 'COM7');

    const badAction = await fetch(`${url}/api/test-action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'INVALID' }),
    });
    assert.equal(badAction.status, 400);

    const goodAction = await fetch(`${url}/api/test-action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'VOL_UP' }),
    });
    assert.equal(goodAction.status, 200);
    assert.deepEqual(bridge.sentActions, ['VOL_UP']);
  });
});
