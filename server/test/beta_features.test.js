'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { WebSocket } = require('ws');

const { createServer } = require('../index');
const {
  parseSha256Sums,
  sha256File,
  isAllowedReleaseUrl,
  buildUpdaterScript,
} = require('../self_updater');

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

function sendUdpJson(port, host, payload) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    sock.send(buf, port, host, (err) => {
      sock.close();
      if (err) reject(err);
      else resolve();
    });
  });
}

test('Beta features: update-check API and UDP gang_slot / checklist / region updates -> WS & /api/progress', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beta-features-'));
  const calibrationPath = path.join(tmpDir, 'calibration.json');

  const server = createServer({
    host: '127.0.0.1',
    httpPort: 18181,
    wsPort: 18182,
    udpPort: 18183,
    commandUdpPort: 0,
    calibrationPath,
    configPath: path.join(tmpDir, 'config.json'),
    enableSaveWatcher: false,
    enableAutoPluginSync: false,
  });

  let ws = null;
  try {
    const info = await server.start();
    const baseUrl = `http://127.0.0.1:${info.httpPort}`;

    // 1. GET /api/app/update-check returns valid JSON with beta version & betaChannel flag + health/self-update status
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.version, '1.3.4');
    assert.ok(health.pluginSync && typeof health.pluginSync.status === 'string');

    const updRes = await fetch(`${baseUrl}/api/app/update-check?force=1`);
    assert.equal(updRes.status, 200);
    const upd = await updRes.json();
    assert.equal(upd.currentVersion, '1.3.4');
    assert.equal(typeof upd.updateAvailable, 'boolean');
    assert.equal(upd.betaChannel, false);
    assert.equal(typeof upd.canSelfUpdate, 'boolean');
    assert.equal(typeof upd.checkedAt, 'number');
    assert.ok(typeof upd.releaseUrl === 'string' && upd.releaseUrl.length > 0);

    const selfUpdStatusRes = await fetch(`${baseUrl}/api/app/self-update/status`);
    assert.equal(selfUpdStatusRes.status, 200);
    const selfUpdStatus = await selfUpdStatusRes.json();
    assert.equal(selfUpdStatus.state, 'idle');
    assert.equal(selfUpdStatus.currentVersion, '1.3.4');

    // 1c. GET /api/vodka/list-dirs returns pure-Node drives & directories without hanging
    const repoRoot = path.resolve(__dirname, '..', '..');
    const dirsRes = await fetch(`${baseUrl}/api/vodka/list-dirs?dir=${encodeURIComponent(repoRoot)}`);
    assert.equal(dirsRes.status, 200);
    const dirsJson = await dirsRes.json();
    assert.equal(dirsJson.ok, true);
    assert.ok(Array.isArray(dirsJson.drives) && dirsJson.drives.length >= 1);
    assert.ok(dirsJson.dirs.some((d) => d.name === 'server') && dirsJson.dirs.some((d) => d.name === 'dashboard'));

    // 1b. GET /api/data/extended, /api/data/thresholds (35 rows), /api/data/catalog, & GET /overlay return valid payloads
    const extRes = await fetch(`${baseUrl}/api/data/extended`);
    assert.equal(extRes.status, 200);
    const ext = await extRes.json();
    assert.equal(ext.ok, true);
    assert.equal(ext.trophies.length, 55);
    assert.equal(ext.challenges.categories.length, 8);
    assert.equal(ext.regions.length, 52);
    assert.ok(ext.animals.length > 100);
    assert.ok(ext.sideMissions.length > 20);
    assert.ok(Array.isArray(ext.vehicles) && ext.vehicles.length >= 271);
    assert.equal(ext.weapons.unique.length, 130);
    assert.ok(ext.weapons.standard.length >= 66);

    const thrRes = await fetch(`${baseUrl}/api/data/thresholds`);
    assert.equal(thrRes.status, 200);
    const thrJson = await thrRes.json();
    assert.equal(thrJson.thresholds.length, 35);

    const catRes = await fetch(`${baseUrl}/api/data/catalog`);
    assert.equal(catRes.status, 200);
    const cat = await catRes.json();
    assert.equal(cat.gang_operations.length, 40);

    const ovRes = await fetch(`${baseUrl}/overlay`);
    assert.equal(ovRes.status, 200);
    const ovHtml = await ovRes.text();
    assert.ok(ovHtml.includes('LOOTGOBLIN 100%'));

    // Connect WebSocket
    ws = new WebSocket(`ws://127.0.0.1:${info.wsPort}`, {origin:baseUrl});
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    // 2. UDP gang_slot_update -> broadcasts gang_details & resolves 'Office Safe' (0xc8134591)
    const gangPromise = waitForWsMessage(ws, (m) => m.type === 'gang_details');
    await sendUdpJson(info.udpPort, '127.0.0.1', {
      type: 'gang_slot_update',
      owner_hash: '0x1234abcd',
      slot: '0x0e3a164e',
      item_hash: '0xc8134591',
      taken: true,
    });
    const gangMsg = await gangPromise;
    assert.ok(gangMsg.gangDetails && gangMsg.gangDetails['1234abcd']);
    assert.equal(gangMsg.gangDetails['1234abcd'].items[0].item, 'Office Safe');
    assert.equal(gangMsg.gangDetails['1234abcd'].items[0].taken, true);

    // 3. UDP checklist_update -> broadcasts checklist_update & updates /api/progress
    const clPromise = waitForWsMessage(ws, (m) => m.type === 'checklist_update');
    await sendUdpJson(info.udpPort, '127.0.0.1', {
      type: 'checklist_update',
      counts: { stunts: 5, hoops: 3 },
    });
    const clMsg = await clPromise;
    assert.equal(clMsg.checklist.counts.stunts, 5);
    assert.equal(clMsg.checklist.counts.hoops, 3);

    // 4. UDP region_update -> broadcasts regions_update & updates /api/progress
    const regPromise = waitForWsMessage(ws, (m) => m.type === 'regions_update');
    await sendUdpJson(info.udpPort, '127.0.0.1', {
      type: 'region_update',
      slug: 'vicecity',
      name: 'Vice City',
    });
    const regMsg = await regPromise;
    assert.ok(regMsg.exploredRegions.visitedCount >= 1);
    assert.ok(regMsg.exploredRegions.visited.some((r) => r.slug === 'vicecity'));

    // 5. Random event / encounter proximity packets must be ignored completely
    let receivedRandomEvent = false;
    const onRandomMsg = (raw) => {
      try {
        const m = JSON.parse(raw.toString('utf8'));
        if (m.source === 'random_event' || m.category === 'encounters') receivedRandomEvent = true;
      } catch {}
    };
    ws.on('message', onRandomMsg);
    await sendUdpJson(info.udpPort, '127.0.0.1', {
      type: 'progress_update',
      source: 'random_event',
      category: 'encounters',
      item_hash: '0xdeadbeef',
      pos: { x: 100, y: 200, z: 10 },
    });
    await new Promise((r) => setTimeout(r, 150));
    ws.off('message', onRandomMsg);
    assert.equal(receivedRandomEvent, false, 'Must NOT broadcast random_event proximity progress');

    // 5b. POST/DELETE /api/game/waypoint broadcasts waypoint_updated WS events
    const wpSetPromise = waitForWsMessage(ws, (m) => m.type === 'waypoint_updated' && m.waypoint && m.waypoint.name === 'Test Waypoint');
    const wpSetRes = await fetch(`${baseUrl}/api/game/waypoint`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ x: -100, y: 200, z: 25, name: 'Test Waypoint' }),
    });
    assert.equal(wpSetRes.status, 200);
    const wpSetJson = await wpSetRes.json();
    assert.equal(typeof wpSetJson.gameLive, 'boolean');
    assert.equal(typeof wpSetJson.pluginOutdated, 'boolean');
    const wpSetMsg = await wpSetPromise;
    assert.equal(wpSetMsg.waypoint.x, -100);
    assert.equal(wpSetMsg.waypoint.y, 200);

    // 5c. UDP waypoint_ack from ASI broadcasts waypoint_ack WS event
    const wpAckPromise = waitForWsMessage(ws, (m) => m.type === 'waypoint_ack' && m.action === 'set');
    await sendUdpJson(info.udpPort, '127.0.0.1', {
      type: 'waypoint_ack',
      action: 'set',
      ok: true,
      waypoint_active: true,
      blip: 77,
      has_wp_native: true,
      has_blip_native: true,
      x: -100,
      y: 200,
      z: 25,
    });
    const wpAckMsg = await wpAckPromise;
    assert.equal(wpAckMsg.waypoint_active, true);
    assert.equal(wpAckMsg.blip, 77);

    const wpDelPromise = waitForWsMessage(ws, (m) => m.type === 'waypoint_updated' && m.waypoint === null);
    const wpDelRes = await fetch(`${baseUrl}/api/game/waypoint`, { method: 'DELETE', headers: {Origin:baseUrl} });
    assert.equal(wpDelRes.status, 200);
    await wpDelPromise;

    // 6. GET /api/progress exposes merged live state (without random_event)
    const progRes = await fetch(`${baseUrl}/api/progress`);
    assert.equal(progRes.status, 200);
    const prog = await progRes.json();
    assert.equal(prog.totalTracked, 0);
    assert.equal(prog.gangDetails['1234abcd'].items[0].item, 'Office Safe');
    assert.equal(prog.checklist.counts.stunts, 5);
    assert.equal(prog.checklist.counts.hoops, 3);
    assert.ok(prog.exploredRegions.visitedCount >= 1);
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Beta features: Python save_parser_bridge returns exploredRegions, gangDetails, and checklist on JSAV', () => {
  const bridgePath = path.resolve(__dirname, '..', 'save_parser_bridge.py');
  const pyCode = [
    'import json, sys',
    'from pathlib import Path',
    'sys.path.insert(0, str(Path(sys.argv[1]).parent))',
    'import save_parser_bridge as spb',
    'sample = json.dumps({"CodeSaveBlocks": [{"Name": "e4fcc5fa", "Data": {"bc515b02": {"keys": ["0x00f01fa2"], "stateFlags": [1], "foundCounts": [1]}}}]}).encode("utf-8")',
    'items, cl, gd, reg, ext = spb.extract_from_jsav_bytes(sample)',
    'print(json.dumps({"items": len(items), "hasChecklist": cl is None or isinstance(cl, dict), "hasGangDetails": isinstance(gd, dict), "exploredRegions": reg, "hasExtended": isinstance(ext, dict)}))',
  ].join('\n');

  const out = execFileSync('python', ['-c', pyCode, bridgePath], { encoding: 'utf8' });
  const parsed = JSON.parse(out.trim());
  assert.ok(parsed.items >= 1);
  assert.equal(parsed.hasChecklist, true);
  assert.equal(parsed.hasGangDetails, true);
  assert.equal(typeof parsed.exploredRegions.visitedCount, 'number');
  assert.equal(parsed.exploredRegions.totalNamed, 52);
});

test('Beta features: self_updater helpers validate URLs, SHA256SUMS, sha256File & preserve configs', async () => {
  assert.equal(
    isAllowedReleaseUrl('https://github.com/Matotoru/LootGoblinTracker/releases/download/v1.3.0-beta.6/LootGoblinTracker-Portable.zip'),
    true
  );
  assert.equal(isAllowedReleaseUrl('https://evil.example.com/payload.zip'), false);
  assert.equal(isAllowedReleaseUrl('http://github.com/Matotoru/LootGoblinTracker/releases/download/v1/a.zip'), false);

  const sampleSums = [
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  other-file.exe',
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef *dist/LootGoblinTracker-Portable.zip',
  ].join('\n');
  assert.equal(
    parseSha256Sums(sampleSums, 'LootGoblinTracker-Portable.zip'),
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  );
  assert.equal(parseSha256Sums('invalid text', 'LootGoblinTracker-Portable.zip'), null);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-upd-unit-'));
  try {
    const f = path.join(tmpDir, 'test.bin');
    fs.writeFileSync(f, 'abc');
    const digest = await sha256File(f);
    assert.equal(digest, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const ps = buildUpdaterScript({
    serverPid: 12345,
    stageContentDir: 'C:\\Temp\\Stage\\LootGoblinTracker-Portable',
    targetDir: 'C:\\Games\\LootGoblinTracker',
    launcherExePath: 'C:\\Games\\LootGoblinTracker\\LootGoblinTracker.exe',
    nodeExePath: 'C:\\Games\\LootGoblinTracker\\node.exe',
    shouldRelaunchLauncher: true,
    logPath: 'C:\\Temp\\apply.log',
  });
  assert.ok(ps.includes('server\\config.json'));
  assert.ok(ps.includes('server\\calibration.json'));
  assert.ok(ps.includes('server\\update_state.json'));
  assert.ok(ps.includes('LootGoblinTracker.exe'));
});

test('save connection rejects foreign origins before starting the reader', async () => {
  const server = createServer({
    host: '127.0.0.1', httpPort: 0, wsPort: 0, udpPort: 0, commandUdpPort: 0,
    enableAutoPluginSync: false, pythonExe: path.join(__dirname, 'missing-reader.exe'),
  });
  server.saveWatcher.saveDirs = [];
  try {
    const info = await server.start();
    const baseUrl = 'http://127.0.0.1:' + info.httpPort;
    const denied = await fetch(baseUrl + '/api/saves/connect', {
      method: 'POST', headers: { Origin: 'https://example.org', 'X-Save-Import': 'connect' },
    });
    assert.equal(denied.status, 403);
    const local = await fetch(baseUrl + '/api/saves/connect', {
      method: 'POST', headers: { Origin: baseUrl, 'X-Save-Import': 'connect' },
    });
    assert.equal(local.status, 502, 'only a local request can reach the missing reader');
  } finally {
    await server.stop();
  }
});

test('save directory replacement, clearing and explicit update channel', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tracking-paths-'));
  const server = createServer({ host: '127.0.0.1', httpPort: 0, wsPort: 0, udpPort: 0,
    commandUdpPort: 0, enableAutoPluginSync: false, configPath: path.join(root, 'config.json') });
  server.saveWatcher.saveDirs = [];
  t.after(async () => { await server.stop(); fs.rmSync(root, {recursive:true, force:true}); });
  const origin = 'http://127.0.0.1:' + (await server.start()).httpPort;
  const configure = async patch => {
    const res = await fetch(origin + '/api/vodka/config', {method:'POST',
      headers:{origin, 'Content-Type':'application/json'}, body:JSON.stringify(patch)});
    assert.equal(res.status, 200);
    await server.saveWatcher.scanNow();
  };
  for (const [folder,hash] of [['A','c1e908d2'],['B','aae49679']]) {
    const saveDir = path.join(root, folder);
    fs.mkdirSync(saveDir);
    fs.writeFileSync(path.join(saveDir, 'game.jsav'), JSON.stringify({CodeSaveBlocks:[
      {Name:'dbf71c51',Data:{Discoverables:[{DiscoverableType:3,NameHashes:[hash],Flags:[1]}]}}]}));
    await configure({saveDir});
    assert.deepEqual(server.saveWatcher.saveDirs, [saveDir]);
    assert.deepEqual(server.getProgressSnapshot().items.map(i=>i.hash), [hash]);
  }
  await configure({saveDir:''});
  assert.equal(server.getProgressSnapshot().totalTracked, 0);
  assert.equal(server.saveWatcher.importStatus,'waiting');
  const restarted = createServer({host:'127.0.0.1', httpPort:0, wsPort:0, udpPort:0,
    commandUdpPort:0, enableAutoPluginSync:false, configPath:path.join(root, 'config.json')});
  await restarted.start();
  try {
    assert.deepEqual(restarted.saveWatcher.saveDirs, []);
  } finally {
    await restarted.stop();
  }
  const nativeFetch = global.fetch;
  t.mock.method(global, 'fetch', (url, opts) => {
    if (!String(url).startsWith('https://')) return nativeFetch(url, opts);
    const stable = {tag_name:'v1.3.4'};
    const data = String(url).endsWith('/latest') ? stable : [stable, {tag_name:'v1.3.5-beta.1', prerelease:true}];
    return Promise.resolve(new Response(JSON.stringify(data)));
  });
  for (const betaChannel of [true,false]) {
    await configure({betaChannel});
    const result = await (await fetch(origin + '/api/app/update-check?force=1')).json();
    assert.equal(result.betaChannel,betaChannel);
    assert.equal(result.latestVersion, betaChannel ? '1.3.5-beta.1' : '1.3.4');
  }
});
