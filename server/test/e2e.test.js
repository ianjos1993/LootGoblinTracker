'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');

const { createServer } = require('../index');
const { DEFAULT_CALIBRATION_POINTS, startMockPlayer } = require('../mock_player');

function waitForWsMessage(ws, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket message`));
    }, timeoutMs);

    function onMsg(raw) {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    }

    ws.on('message', onMsg);
  });
}

test('E2E: HTTP APIs, calibration broadcast, ping/pong, and mock_player UDP -> WS', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-server-'));
  const calibrationPath = path.join(tmpDir, 'calibration.json');

  const server = createServer({
    host: '127.0.0.1',
    httpPort: 0,
    wsPort: 0,
    udpPort: 0,
    commandUdpPort: 0,
    enableAutoPluginSync: false,
    calibrationPath,
    enableSaveWatcher: false,
  });

  let ws = null;
  let mock = null;

  try {
    const info = await server.start();
    assert.ok(Number.isInteger(info.httpPort) && info.httpPort > 0);
    assert.ok(Number.isInteger(info.wsPort) && info.wsPort > 0);
    assert.ok(Number.isInteger(info.udpPort) && info.udpPort > 0);

    const baseUrl = `http://127.0.0.1:${info.httpPort}`;

    // 1. GET /api/health + CORS header check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), null);
    for (const [method, origin] of [['GET','https://example.org'], ['OPTIONS','null'], ['POST',null]]) {
      const result = await fetch(baseUrl + '/api/health', {method, headers:origin ? {origin} : {}});
      assert.equal(result.status,403);
    }
    const checkHost = await new Promise((resolve, reject) => {
      const req = require('node:http').get(baseUrl + '/api/health', {headers:{Host:'example.org:' + info.httpPort}}, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
    });
    assert.equal(checkHost, 403);
    const foreign = new WebSocket('ws://127.0.0.1:' + info.wsPort, {origin:'https://example.org'});
    await new Promise((resolve,reject) => {
      foreign.once('open', () => { foreign.close(); reject(new Error('Foreign origin accepted')); });
      foreign.once('error', error => /401|403/.test(error.message) ? resolve() : reject(error));
    });
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.calibrated, false);

    // 2. GET /api/data/markers, /thresholds, /catalog
    const markersRes = await fetch(`${baseUrl}/api/data/markers`);
    assert.equal(markersRes.status, 200);
    const markers = await markersRes.json();
    assert.equal(markers.total, 798);
    assert.ok(Array.isArray(markers.markers) && markers.markers.length === 798);

    const thresholdsRes = await fetch(`${baseUrl}/api/data/thresholds`);
    assert.equal(thresholdsRes.status, 200);
    const thresholds = await thresholdsRes.json();
    assert.ok(Array.isArray(thresholds.thresholds) && thresholds.thresholds.length >= 15);

    const catalogRes = await fetch(`${baseUrl}/api/data/catalog`);
    assert.equal(catalogRes.status, 200);
    const catalog = await catalogRes.json();
    assert.ok(catalog.counts.collectibles > 500);
    assert.ok(catalog.counts.vehicles > 100);
    assert.ok(catalog.counts.gang_operations > 30);
    assert.ok(catalog.counts.robbery_locations > 100);
    assert.ok(catalog.counts.missions > 100);

    // 3. Connect WebSocket client to the bound port
    ws = new WebSocket(`ws://127.0.0.1:${info.wsPort}`, {origin:baseUrl});
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    // 4. Verify MV3 keepalive ping -> pong
    const pongPromise = waitForWsMessage(ws, (m) => m.type === 'pong');
    ws.send(JSON.stringify({ type: 'ping' }));
    const pong = await pongPromise;
    assert.equal(pong.type, 'pong');
    assert.equal(typeof pong.ts, 'number');

    // 5. Reject collinear calibration via POST /api/calibration
    const badCalRes = await fetch(`${baseUrl}/api/calibration`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        points: [
          { game: { x: 0, y: 0 }, map: { u: 0.1, v: 0.1 } },
          { game: { x: 100, y: 100 }, map: { u: 0.5, v: 0.5 } },
          { game: { x: 200, y: 200 }, map: { u: 0.9, v: 0.9 } },
        ],
      }),
    });
    assert.equal(badCalRes.status, 400);
    const badCal = await badCalRes.json();
    assert.equal(badCal.code, 'COLLINEAR_POINTS');

    // 6. POST /api/calibration with valid Leonida points & verify WS broadcast
    const calBroadcastPromise = waitForWsMessage(ws, (m) => m.type === 'calibration_updated');
    const calRes = await fetch(`${baseUrl}/api/calibration`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ points: DEFAULT_CALIBRATION_POINTS }),
    });
    assert.equal(calRes.status, 200);
    const calData = await calRes.json();
    assert.equal(calData.calibrated, true);
    assert.ok(calData.rmse < 1e-12);
    assert.equal(fs.existsSync(calibrationPath), true);

    const calBroadcast = await calBroadcastPromise;
    assert.equal(calBroadcast.calibration.calibrated, true);

    // Verify GET /api/calibration returns saved calibration
    const getCalRes = await fetch(`${baseUrl}/api/calibration`);
    assert.equal(getCalRes.status, 200);
    const getCal = await getCalRes.json();
    assert.equal(getCal.calibrated, true);
    assert.equal(getCal.pointCount, 4);

    // 7. Start mock_player -> UDP -> WS (telemetry + progress_update)
    const telemetryPromise = waitForWsMessage(
      ws,
      (m) => m.type === 'telemetry' && m.map_pos && typeof m.map_pos.u === 'number'
    );
    const progressPromise = waitForWsMessage(
      ws,
      (m) => m.type === 'progress_update' && m.source === 'runtime_hook'
    );

    mock = startMockPlayer({
      udpPort: info.udpPort,
      intervalMs: 40,
      pickupEveryTicks: 2,
    });

    const telemetry = await telemetryPromise;
    assert.equal(telemetry.type, 'telemetry');
    assert.ok(telemetry.map_pos.u > 0 && telemetry.map_pos.u < 1);
    assert.ok(telemetry.map_pos.v > 0 && telemetry.map_pos.v < 1);
    // First waypoint is Ocean Beach (u=0.6875, v=0.4898)
    assert.ok(Math.abs(telemetry.map_pos.u - 0.6875) < 0.02);
    assert.ok(Math.abs(telemetry.map_pos.v - 0.4898) < 0.02);

    const progressMsg = await progressPromise;
    assert.equal(progressMsg.source, 'runtime_hook');
    assert.equal(progressMsg.hash, 'fde58ff0');
    assert.equal(progressMsg.name, 'streetartaholtrashloc001');

    // 8. Verify GET /api/progress reflects tracked item & telemetry
    const progRes = await fetch(`${baseUrl}/api/progress`);
    assert.equal(progRes.status, 200);
    const prog = await progRes.json();
    assert.ok(prog.totalTracked >= 1);
    assert.ok(prog.items.some((i) => i.hash === 'fde58ff0'));
    assert.ok(prog.lastTelemetry && prog.lastTelemetry.map_pos);
  } finally {
    if (mock) mock.stop();
    if (ws) {
      ws.terminate();
    }
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
