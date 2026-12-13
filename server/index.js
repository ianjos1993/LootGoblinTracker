'use strict';

const dgram = require('dgram');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');

const {
  DEFAULT_CALIBRATION_PATH,
  CalibrationError,
  solveAffineCalibration,
  gameToMap,
  loadCalibration,
  saveCalibration,
} = require('./calibration');
const { loadDataCatalog } = require('./catalog');
const { VodkaSaveWatcher, defaultPython } = require('./save_watcher');
const { startMockPlayer } = require('./mock_player');
const {
  loadConfig,
  saveConfig,
  detectVodkaEnvironment,
  autoSyncInstalledPlugin,
  getLanUrls,
  runDeploy,
  runDiagnose,
  listDirectories,
  browseFolderDialog,
  parseViceTraceContent,
  openBrowser,
} = require('./vodka_manager');
const { loadUpdateState, checkAndUpdateMapData } = require('./data_updater');
const { createSelfUpdater } = require('./self_updater');

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_HTTP_PORT = 8080;
const DEFAULT_WS_PORT = 8765;
const DEFAULT_UDP_PORT = 8766;
const DEFAULT_CMD_UDP_PORT = 8767;
const DEFAULT_DASHBOARD_DIR = path.resolve(__dirname, '..', 'dashboard');
const APP_VERSION = '1.3.4';
const GITHUB_RELEASE_LATEST_URL = 'https://api.github.com/repos/Matotoru/LootGoblinTracker/releases/latest';
const GITHUB_RELEASES_LIST_URL = 'https://api.github.com/repos/Matotoru/LootGoblinTracker/releases?per_page=10';

// Item slot label hashes from game text (Save Garage gangs.py ITEM_LABELS)
const GANG_ITEM_LABELS = {
  '6a3946ae': 'Crowex Watch',
  '0368ccbe': 'Crowex Watch',
  'b0f0574a': 'Crowex Watch',
  '9654ebf3': 'Crowex Watch',
  'f68c21a0': 'Crowex Watch',
  'cf04c5b9': 'Blanc & Giroux Watch',
  '415c4713': 'Blanc & Giroux Watch',
  'ee789964': 'Blanc & Giroux Watch',
  'b92fdddb': 'Novak Watch',
  '7966aa6a': 'Novak Watch',
  '15c91700': 'Custom weapon',
  '06986915': 'Custom vehicle',
  'f9b9ccb4': 'Custom vehicle',
  '214f74f7': 'Unique Truck',
  'e5b9646b': 'Unique Variant',
  '883fe265': 'Unique Variant',
  'c8134591': 'Office Safe',
  '39929752': 'Office Safe',
  '691bceb2': 'Office Safe',
  '81ea3213': 'Office Safe',
  'f01ba75c': 'Office Safe',
  '14992ded': 'Office Safe',
  '6cec4ead': 'Office Safe',
  '3825210a': 'Safe',
  '15475845': 'Safe',
  '4397cd0d': 'Safe',
  '83e256d7': 'Locked Safe',
  '4f219949': 'Locked Safe',
  '216552c8': 'Locked Safe',
  '5a21ff87': 'Closet Safe',
  '128d726e': 'Upstairs Safe',
  'af92fd7c': 'Dock Warehouse Safe',
  'a39646d3': 'Lieutenant Room Safe',
  '03e1b604': 'Warehouse Safe',
  'b394172f': 'Garage Safe',
};

function compareSemver(remoteTag, localTag) {
  const parse = (v) => {
    const cleaned = String(v || '').trim().replace(/^v/i, '');
    const dashIdx = cleaned.indexOf('-');
    const core = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
    const preRaw = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';
    const parts = core.split('.').map((n) => parseInt(n, 10) || 0);
    const preParts = preRaw
      ? preRaw.split('.').map((tok) => (/^\d+$/.test(tok) ? Number(tok) : tok.toLowerCase()))
      : [];
    return { major: parts[0] || 0, minor: parts[1] || 0, patch: parts[2] || 0, pre: Boolean(preRaw), preParts };
  };
  const r = parse(remoteTag);
  const l = parse(localTag);
  if (r.major !== l.major) return r.major > l.major ? 1 : -1;
  if (r.minor !== l.minor) return r.minor > l.minor ? 1 : -1;
  if (r.patch !== l.patch) return r.patch > l.patch ? 1 : -1;
  if (r.pre !== l.pre) return r.pre ? -1 : 1; // stable release > pre-release on same core version
  const maxLen = Math.max(r.preParts.length, l.preParts.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i >= r.preParts.length) return -1;
    if (i >= l.preParts.length) return 1;
    const rp = r.preParts[i];
    const lp = l.preParts[i];
    if (rp === lp) continue;
    if (typeof rp === 'number' && typeof lp === 'number') return rp > lp ? 1 : -1;
    if (typeof rp === 'number') return -1;
    if (typeof lp === 'number') return 1;
    return rp > lp ? 1 : -1;
  }
  return 0;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function isLoopback(address) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
}

// Compare against the actual listening interface, never a caller-provided base URL.
function trustedDashboard(req, dashboardPort, websocket = false) {
  const local = req.socket.localAddress?.replace(/^::ffff:/, '');
  const hosts = isLoopback(local) ? ['127.0.0.1', 'localhost'] : [local];
  const { host, origin } = req.headers;
  if (!dashboardPort || !local || req.headers['sec-fetch-site'] === 'cross-site') return false;
  return hosts.some(name => {
    const authority = (port) => port === 80 ? name : name + ':' + port;
    if (host !== authority(req.socket.localPort)) return false;
    if (origin === undefined) return !websocket && ['GET', 'HEAD'].includes(req.method);
    return origin === 'http://' + authority(dashboardPort);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

function createServer(options = {}) {
  const host = options.host || DEFAULT_HOST;
  const httpPort = options.httpPort !== undefined ? options.httpPort : Number(process.env.HTTP_PORT || DEFAULT_HTTP_PORT);
  const wsPort = options.wsPort !== undefined ? options.wsPort : Number(process.env.WS_PORT || DEFAULT_WS_PORT);
  const udpPort = options.udpPort !== undefined ? options.udpPort : Number(process.env.UDP_PORT || DEFAULT_UDP_PORT);
  const commandUdpPort = options.commandUdpPort !== undefined ? options.commandUdpPort : Number(process.env.CMD_UDP_PORT || DEFAULT_CMD_UDP_PORT);
  const calibrationPath = options.calibrationPath || DEFAULT_CALIBRATION_PATH;
  const dashboardDir = path.resolve(options.dashboardDir || DEFAULT_DASHBOARD_DIR);
  const enableSaveWatcher = options.enableSaveWatcher !== false;
  const enableAutoPluginSync =
    options.enableAutoPluginSync !== undefined
      ? options.enableAutoPluginSync !== false
      : process.env.AUTO_PLUGIN_SYNC !== '0';

  let dataCatalog = options.dataCatalog || loadDataCatalog();
  let calibration = loadCalibration(calibrationPath);

  const startedAt = Date.now();
  let lastTelemetry = null;
  let lastTelemetryAt = 0;
  let telemetryCount = 0;
  let mockRunner = null;
  let mockRunning = false;
  let pluginSyncState = { status: 'idle', updatedFiles: [], lockedFiles: [], ts: 0 };
  let pluginSyncRetryTimer = null;
  const updateCheckCache = {};
  const selfUpdater = createSelfUpdater({
    rootDir: options.rootDir || ROOT_DIR,
    currentVersion: APP_VERSION,
    onBeforeExit: async () => {
      try {
        await stop();
      } catch {
        // ignore close errors during restart
      }
      process.exit(42);
    },
  });
  let extendedCatalogCache = null;
  let activeWaypoint = null;
  const arrivalRadiusMeters = 20;

  function forgetWaypoint() {
    activeWaypoint = null;
    broadcast({ type: 'waypoint_updated', waypoint: null, ts: Date.now() });
  }
  const liveGangDetails = {};
  const liveChecklistCounts = {};
  const liveExploredRegionsMap = new Map();

  function normHex8(h) {
    if (!h) return '';
    let s = String(h).trim().toLowerCase().replace(/^0x/, '');
    if (/^[0-9a-f]{1,8}$/.test(s)) return s.padStart(8, '0');
    return s;
  }

  function getMergedGangDetails() {
    const out = {};
    const sw = saveWatcher.lastGangDetails || {};
    for (const [k, v] of Object.entries(sw)) {
      out[k] = { ...v, items: Array.isArray(v.items) ? v.items.map((x) => ({ ...x })) : [] };
    }
    for (const [k, v] of Object.entries(liveGangDetails)) {
      if (!out[k]) {
        out[k] = { ...v, items: [...v.items] };
      } else {
        const mergedItems = [...out[k].items];
        for (const liveSl of v.items || []) {
          const existing = mergedItems.find((m) => normHex8(m.slot) === normHex8(liveSl.slot));
          if (existing) {
            if (liveSl.taken) existing.taken = true;
            if (!existing.item && liveSl.item) existing.item = liveSl.item;
          } else {
            mergedItems.push({ ...liveSl });
          }
        }
        out[k] = { ...out[k], items: mergedItems };
      }
    }
    return out;
  }

  function getMergedChecklist() {
    const counts = { ...liveChecklistCounts };
    const swCl = saveWatcher.lastChecklist;
    if (swCl && Array.isArray(swCl.lines)) {
      for (const ln of swCl.lines) {
        if (ln && ln.key && typeof ln.count === 'number') {
          counts[ln.key] = Math.max(counts[ln.key] || 0, ln.count);
        }
      }
    }
    return { counts, checklist: swCl || null };
  }

  function getMergedExploredRegions() {
    const map = new Map();
    const swReg = saveWatcher.lastExploredRegions;
    if (swReg && Array.isArray(swReg.visited)) {
      for (const r of swReg.visited) {
        if (r && r.slug) map.set(r.slug, r);
      }
    }
    for (const [slug, r] of liveExploredRegionsMap.entries()) {
      map.set(slug, r);
    }
    return {
      visited: Array.from(map.values()),
      visitedCount: Math.max(swReg?.visitedCount || 0, map.size),
      totalNamed: swReg?.totalNamed || 52,
      revealedCells: swReg?.revealedCells || 0,
      totalCells: swReg?.totalCells || 889,
    };
  }

  // Progress store keyed by normalized hash (or fallback item id)
  const progressByHash = new Map();

  // WebSocket server (binds on options.bindHost || host so LAN companion devices can connect)
  const bindHost = options.bindHost || host;
  const wss = new WebSocketServer({
    host: bindHost, port: wsPort, maxPayload: 8192,
    verifyClient: ({req}) => trustedDashboard(req, httpServer.address()?.port, true),
  });

  function broadcast(payload) {
    const encoded = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(encoded);
        } catch {
          // ignore closing client
        }
      }
    }
  }

  function recordProgressItems(rawItems, defaultSource = 'runtime_hook', meta = {}) {
    const itemsArray = Array.isArray(rawItems) ? rawItems : [rawItems];
    const addedOrUpdated = [];

    for (const raw of itemsArray) {
      if (!raw || typeof raw !== 'object') continue;
      const normalizedHash =
        dataCatalog.normalizeHash(raw.item_hash || raw.hash || raw.key_hash || raw.id) ||
        (typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().toLowerCase() : null);
      if (!normalizedHash) continue;

      const resolved = dataCatalog.lookupHash(normalizedHash);
      // Pre-ownership plugin builds reported shop visibility as a pickup.
      if ((raw.category === 'weapons' || resolved?.type === 'weapon') &&
          (raw.source || defaultSource) === 'runtime_hook') continue;
      const existing = progressByHash.get(normalizedHash);

      const entry = {
        hash: normalizedHash,
        item_hash: `0x${normalizedHash}`,
        name: raw.item_name || raw.name || (resolved && resolved.name) || (existing && existing.name) || normalizedHash,
        item_name: raw.item_name || raw.name || (resolved && resolved.name) || (existing && existing.name) || normalizedHash,
        category: raw.category || (resolved && resolved.category) || (existing && existing.category) || 'collectibles',
        itemType: raw.itemType || raw.item_type || (resolved && resolved.type) || (existing && existing.itemType) || 'unknown',
        source: raw.source || defaultSource,
        collected: raw.collected !== false,
        ts: raw.ts || Date.now(),
        ...(raw.pos ? { pos: raw.pos } : {}),
        ...(raw.map_pos ? { map_pos: raw.map_pos } : {}),
        ...(raw.saveLabel ? { saveLabel: raw.saveLabel } : {}),
      };

      const isNew = !existing;
      progressByHash.set(normalizedHash, entry);
      if (isNew || raw.forceBroadcast) {
        addedOrUpdated.push(entry);
      }
    }

    if (addedOrUpdated.length > 0 && defaultSource !== 'save_parser') {
      const event = {
        type: 'progress_update',
        source: defaultSource,
        items: addedOrUpdated,
        // Convenience top-level fields matching unified Master Spec + legacy listeners
        ...(addedOrUpdated.length === 1
          ? {
              hash: addedOrUpdated[0].hash,
              item_hash: addedOrUpdated[0].item_hash,
              name: addedOrUpdated[0].name,
              item_name: addedOrUpdated[0].item_name,
              category: addedOrUpdated[0].category,
              itemType: addedOrUpdated[0].itemType,
              collected: addedOrUpdated[0].collected,
              ...(addedOrUpdated[0].pos ? { pos: addedOrUpdated[0].pos } : {}),
            }
          : {}),
        totalTracked: progressByHash.size,
        ...(meta.saveLabel ? { saveLabel: meta.saveLabel } : {}),
        ...(meta.header ? { header: meta.header } : {}),
        ts: Date.now(),
      };
      broadcast(event);
      return event;
    }
    return null;
  }

  function sendCommandToPlugin(payload) {
    return new Promise((resolve) => {
      if (!commandUdpPort || commandUdpPort <= 0) {
        resolve(false);
        return;
      }
      const sock = dgram.createSocket('udp4');
      const buf = Buffer.from(JSON.stringify(payload), 'utf8');
      sock.send(buf, commandUdpPort, '127.0.0.1', (err) => {
        sock.close();
        resolve(!err);
      });
    });
  }

  function loadExtendedCatalog() {
    if (extendedCatalogCache) return Promise.resolve(extendedCatalogCache);
    const bridgeScript = path.resolve(__dirname, 'save_parser_bridge.py');
    const catalogFile = path.join(__dirname, 'extended_catalog.json');
    if (fs.existsSync(catalogFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
        if (parsed.ok && ['animals', 'sideMissions', 'trophies', 'standouts', 'extraCollectibles'].every(k => parsed[k]?.length)) {
          extendedCatalogCache = parsed;
          return Promise.resolve(parsed);
        }
      } catch {
        console.warn('[catalog] Cannot read bundled catalog, rebuilding from Save Garage.');
      }
    }
    const pythonExe = options.pythonExe || defaultPython;
    return new Promise((resolve) => {
      execFile(pythonExe, [bridgeScript, '--catalog-meta'], { timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        if (err) {
          resolve({ ok: false, error: err.message, regions: [], challenges: { categories: [], known: [], of: 80 }, trophies: [], animals: [], sideMissions: [] });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          if (parsed && parsed.ok) extendedCatalogCache = parsed;
          resolve(parsed);
        } catch (parseErr) {
          resolve({ ok: false, error: parseErr.message, regions: [], challenges: { categories: [], known: [], of: 80 }, trophies: [], animals: [], sideMissions: [] });
        }
      });
    });
  }

  function getProgressSnapshot() {
    const items = Array.from(progressByHash.values());
    const byCategory = {};
    const bySource = {};
    for (const item of items) {
      byCategory[item.category] = (byCategory[item.category] || 0) + 1;
      bySource[item.source] = (bySource[item.source] || 0) + 1;
    }
    return {
      slotId: saveWatcher.slotId,
      totalTracked: items.length,
      byCategory,
      bySource,
      items,
      lastTelemetry,
      lastTelemetryAt,
      activeWaypoint,
      gangDetails: getMergedGangDetails(),
      checklist: getMergedChecklist(),
      exploredRegions: getMergedExploredRegions(),
      extendedProgress: saveWatcher.lastExtendedProgress || null,
      saveWatcher: saveWatcher.getStatus(),
      pluginSync: pluginSyncState,
    };
  }

  function runAutoPluginSync(notify = true) {
    if (!enableAutoPluginSync) return pluginSyncState;
    let res;
    try {
      res = autoSyncInstalledPlugin({
        configPath: options.configPath,
        repoRoot: options.rootDir || ROOT_DIR,
      });
    } catch (err) {
      res = { status: 'error', updatedFiles: [], lockedFiles: [], error: err?.message || String(err), ts: Date.now() };
    }
    const prevKey = `${pluginSyncState.status}:${(pluginSyncState.updatedFiles || []).join(',')}`;
    const nextKey = `${res.status}:${(res.updatedFiles || []).join(',')}`;
    pluginSyncState = res;

    if (res.status === 'locked' && !pluginSyncRetryTimer) {
      pluginSyncRetryTimer = setInterval(() => runAutoPluginSync(true), 15000);
      if (typeof pluginSyncRetryTimer.unref === 'function') pluginSyncRetryTimer.unref();
    } else if (res.status !== 'locked' && pluginSyncRetryTimer) {
      clearInterval(pluginSyncRetryTimer);
      pluginSyncRetryTimer = null;
    }

    if (notify && nextKey !== prevKey && (res.status === 'updated' || res.status === 'locked')) {
      broadcast({ type: 'plugin_sync', ...res,
        lockedFiles: res.lockedFiles.map(({file, code}) => ({file, code})) });
    }
    return res;
  }

  function clientProgress() {
    const {saveWatcher: watcher, pluginSync, ...progress} = getProgressSnapshot();
    return progress;
  }

  wss.on('connection', (ws) => {
    ws.on('error', () => ws.terminate());
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } else if (msg.type === 'get_state') {
        ws.send(
          JSON.stringify({
            type: 'state_snapshot',
            calibration,
            telemetry: lastTelemetry,
            progress: clientProgress(),
            ts: Date.now(),
          })
        );
      }
    });
  });

  // UDP Receiver for telemetry & progress_update datagrams from game plugin (1 MB SO_RCVBUF)
  const udpSocket = dgram.createSocket({ type: 'udp4', recvBufferSize: 1024 * 1024 });

  udpSocket.on('message', (buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'telemetry') {
      const x = typeof msg.x === 'number' ? msg.x : msg.pos && typeof msg.pos.x === 'number' ? msg.pos.x : null;
      const y = typeof msg.y === 'number' ? msg.y : msg.pos && typeof msg.pos.y === 'number' ? msg.pos.y : null;
      const z = typeof msg.z === 'number' ? msg.z : msg.pos && typeof msg.pos.z === 'number' ? msg.pos.z : 0;

      const headingRad =
        typeof msg.heading_rad === 'number'
          ? msg.heading_rad
          : typeof msg.heading === 'number'
            ? (msg.heading * Math.PI) / 180
            : 0;

      const enriched = {
        ...msg,
        type: 'telemetry',
        x,
        y,
        z,
        pos: { x: x !== null ? x : 0, y: y !== null ? y : 0, z },
        heading_rad: headingRad,
        in_vehicle: Boolean(msg.in_vehicle),
        zone_hash: msg.zone_hash || '0x00000000',
        ts: msg.ts || Date.now(),
      };

      if (x !== null && y !== null && calibration && calibration.calibrated) {
        const mapPos = gameToMap(calibration, x, y);
        if (mapPos) {
          enriched.map_pos = mapPos;
        }
      }

      lastTelemetry = enriched;
      lastTelemetryAt = Date.now();
      telemetryCount += 1;
      broadcast(enriched);
      if (activeWaypoint && msg.source !== 'mock_player' && Number.isFinite(x) && Number.isFinite(y) &&
          Math.hypot(activeWaypoint.x - x, activeWaypoint.y - y) <= arrivalRadiusMeters) {
        const target = activeWaypoint;
        forgetWaypoint();
        void sendCommandToPlugin({ cmd: 'clear_waypoint', x: target.x, y: target.y });
      }
    } else if (msg.type === 'waypoint_removed') {
      if (activeWaypoint && Number.isFinite(msg.x) && Number.isFinite(msg.y) &&
          Math.hypot(activeWaypoint.x - msg.x, activeWaypoint.y - msg.y) <= 1) {
        forgetWaypoint();
      }
    } else if (msg.type === 'progress_update') {
      const source = msg.source || 'runtime_hook';
      if (source === 'random_event' || msg.category === 'encounters') {
        // Proximity-based encounter auto-marking disabled per user request
        return;
      }
      if (Array.isArray(msg.items)) {
        recordProgressItems(msg.items, source);
      } else {
        recordProgressItems([msg], source);
      }
    } else if (msg.type === 'gang_slot_update') {
      const ownerHash = normHex8(msg.owner_hash || msg.owner);
      const slotHash = normHex8(msg.slot);
      const itemHash = normHex8(msg.item_hash);
      if (!ownerHash || !slotHash) return;
      const itemLabel = (itemHash && GANG_ITEM_LABELS[itemHash]) || (itemHash && itemHash !== '00000000' ? `0x${itemHash}` : 'Valuable');
      if (!liveGangDetails[ownerHash]) {
        liveGangDetails[ownerHash] = { id: ownerHash, discovered: true, cleared: false, items: [] };
      }
      const list = liveGangDetails[ownerHash].items;
      const idx = list.findIndex((x) => normHex8(x.slot) === slotHash);
      const nextSlot = { slot: slotHash, item: itemLabel, taken: Boolean(msg.taken) };
      if (idx >= 0) list[idx] = nextSlot;
      else list.push(nextSlot);
      broadcast({ type: 'gang_details', gangDetails: getMergedGangDetails(), ts: Date.now() });
    } else if (msg.type === 'checklist_update' && msg.counts && typeof msg.counts === 'object') {
      let changed = false;
      for (const [k, v] of Object.entries(msg.counts)) {
        const num = Number(v);
        if (!Number.isFinite(num) || num < 0) continue;
        if ((liveChecklistCounts[k] || -1) < num) {
          liveChecklistCounts[k] = num;
          changed = true;
        }
      }
      if (changed) {
        broadcast({ type: 'checklist_update', checklist: getMergedChecklist(), ts: Date.now() });
      }
    } else if (msg.type === 'region_update' && msg.slug) {
      const slug = String(msg.slug).trim().toLowerCase();
      if (slug && !liveExploredRegionsMap.has(slug)) {
        liveExploredRegionsMap.set(slug, { slug, name: msg.name || slug });
        broadcast({ type: 'regions_update', exploredRegions: getMergedExploredRegions(), ts: Date.now() });
      }
    } else if (msg.type === 'waypoint_ack') {
      broadcast({ type: 'waypoint_ack', ...msg, ts: Date.now() });
    }
  });

  // Read-only VODKA Save Watcher (automatically includes saveDir saved in server/config.json)
  const initialCfg = loadConfig(options.configPath);
  const initialSaveDirs = options.saveDirs ?? (initialCfg.saveDir ? [initialCfg.saveDir] :
    initialCfg.saveDiscoveryDisabled ? [] : undefined);
  const saveWatcher = new VodkaSaveWatcher({
    saveDirs: initialSaveDirs,
    pollIntervalMs: options.savePollIntervalMs || 5000,
    keysPath: options.keysPath,
    catalog: dataCatalog,
    onSlotChanged: () => {
      progressByHash.clear();
      liveExploredRegionsMap.clear();
      for (const obj of [liveGangDetails, liveChecklistCounts]) {
        for (const key of Object.keys(obj)) delete obj[key];
      }
      broadcast({type: 'state_snapshot', progress: clientProgress()});
    },
    onProgress: (newItems, meta) => {
      recordProgressItems(newItems, 'save_parser', meta);
    },
    onSaveParsed: () => {
      for (const [hash, entry] of progressByHash) {
        if (entry.source === 'save_parser' && !saveWatcher.knownHashes.has(hash)) progressByHash.delete(hash);
      }
      broadcast({type: 'state_snapshot', progress: clientProgress()});
    },
  });

  // Static file server helper for ../dashboard/
  function serveDashboardStatic(req, res, pathname) {
    const relPath = pathname === '/' ? 'index.html' : pathname === '/overlay' ? 'overlay.html' : pathname.replace(/^\/+/, '');
    const resolvedPath = path.resolve(dashboardDir, relPath);
    const relativeToRoot = path.relative(dashboardDir, resolvedPath);

    // Prevent directory traversal outside dashboard/
    if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }

    let targetPath = resolvedPath;
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      targetPath = path.join(targetPath, 'index.html');
    }

    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      sendJson(res, 404, { error: 'Not found', path: pathname });
      return;
    }

    const ext = path.extname(targetPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
    if (ext === '.html') {
      const html = fs.readFileSync(targetPath, 'utf8')
        .replace('<meta name="lootgoblin-ws-port" content="8765" />', `<meta name="lootgoblin-ws-port" content="${wsPort}" />`);
      res.end(html);
      return;
    }
    fs.createReadStream(targetPath).pipe(res);
  }

  // HTTP Server
  const httpServer = http.createServer(async (req, res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (!trustedDashboard(req, req.socket.localPort)) {
      sendJson(res, 403, {error:'Use the tracker dashboard.'});
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url, `http://${host}`);
    } catch {
      sendJson(res, 400, { error: 'Malformed URL' });
      return;
    }

    const pathname = parsedUrl.pathname;
    const remote = !isLoopback(req.socket.remoteAddress);
    if (remote && (pathname.startsWith('/api/vodka/') || pathname.startsWith('/api/app/') ||
        !['GET', 'HEAD'].includes(req.method))) {
      sendJson(res, 403, {error:'Open Setup on the tracker PC.'});
      return;
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      const httpAddr = httpServer.address();
      const wsAddr = wss.address();
      const udpAddr = udpSocket.address();
      sendJson(res, 200, {
        status: 'ok',
        version: APP_VERSION,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        ports: {
          http: httpAddr ? httpAddr.port : httpPort,
          ws: wsAddr ? wsAddr.port : wsPort,
          udp: udpAddr ? udpAddr.port : udpPort,
        },
        wsClients: wss.clients.size,
        gameCommandsEnabled: commandUdpPort > 0,
        calibrated: Boolean(calibration && calibration.calibrated),
        telemetryCount,
        trackedCount: progressByHash.size,
        ...(remote ? {} : {saveWatcher: saveWatcher.getStatus(), pluginSync: pluginSyncState}),
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/calibration') {
      sendJson(res, 200, calibration);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/calibration') {
      try {
        const body = await readJsonBody(req);
        const solved = solveAffineCalibration(body.points);
        saveCalibration(solved, calibrationPath);
        calibration = solved;

        broadcast({
          type: 'calibration_updated',
          calibration,
          ts: Date.now(),
        });

        sendJson(res, 200, calibration);
      } catch (err) {
        const status = err instanceof CalibrationError ? 400 : 400;
        sendJson(res, status, {
          error: err.message,
          code: err.code || 'BAD_REQUEST',
        });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/data/markers') {
      if (!dataCatalog.markers) {
        sendJson(res, 404, { error: 'Markers dataset not found' });
        return;
      }
      sendJson(res, 200, dataCatalog.markers);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/data/thresholds') {
      if (!dataCatalog.thresholds) {
        sendJson(res, 404, { error: 'Thresholds dataset not found' });
        return;
      }
      sendJson(res, 200, dataCatalog.thresholds);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/data/update-status') {
      sendJson(res, 200, loadUpdateState());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/data/update') {
      try {
        const result = await checkAndUpdateMapData({ force: true });
        if (result.updated) {
          if (!options.dataCatalog) {
            dataCatalog = loadDataCatalog();
          }
          broadcast({
            type: 'data_updated',
            counts: result.state.counts || {},
            ts: Date.now(),
          });
        }
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/data/catalog') {
      sendJson(res, 200, dataCatalog.catalog);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/map/weapons.json') {
      const weapFile = path.resolve(__dirname, '..', 'vendor', 'gta6-weapons-data', 'unique_weapons.json');
      if (!fs.existsSync(weapFile)) {
        sendJson(res, 200, []);
        return;
      }
      const raw = fs.readFileSync(weapFile, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(raw),
        'Cache-Control': 'no-store',
      });
      res.end(raw);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/map/extra_pois.json') {
      const extraFile = path.resolve(__dirname, '..', 'vendor', 'gta6-weapons-data', 'extra_pois.json');
      if (!fs.existsSync(extraFile)) {
        sendJson(res, 200, []);
        return;
      }
      const stat = fs.statSync(extraFile);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(extraFile).pipe(res);
      return;
    }

    // --- Local HD Leonida Vector Map Assets (vendor/save-garage/ui/map & map3d) ---
    if (req.method === 'GET' && pathname.startsWith('/api/map/')) {
      const fileName = pathname.slice('/api/map/'.length);
      const allowedMapFiles = {
        'land.webp': 'image/webp',
        'leonida.json': 'application/json; charset=utf-8',
        'meta': 'application/json; charset=utf-8',
        'places.json': 'application/json; charset=utf-8',
        'places-vehicles.json': 'application/json; charset=utf-8',
        'minimap.bin.gz': 'application/octet-stream',
        'world.bin.gz': 'application/octet-stream',
        'gamemap.bin.gz': 'application/octet-stream',
      };
      if (Object.prototype.hasOwnProperty.call(allowedMapFiles, fileName)) {
        const diskName = fileName === 'meta' ? 'leonida.json' : fileName;
        const mapFile = path.resolve(__dirname, '..', 'vendor', 'save-garage', 'ui', 'map', diskName);
        if (!fs.existsSync(mapFile)) {
          sendJson(res, 404, { error: `Map asset not found: ${diskName}` });
          return;
        }
        const stat = fs.statSync(mapFile);
        res.writeHead(200, {
          'Content-Type': allowedMapFiles[fileName],
          'Content-Length': stat.size,
          'Cache-Control': diskName.endsWith('.json') ? 'no-store' : 'public, max-age=86400',
        });
        fs.createReadStream(mapFile).pipe(res);
        return;
      }
    }

    if (req.method === 'GET' && pathname.startsWith('/api/map3d/')) {
      const fileName = pathname.slice('/api/map3d/'.length);
      if (fileName === 'paint.js' || fileName === 'data.js') {
        const jsFile = path.resolve(__dirname, '..', 'vendor', 'save-garage', 'ui', 'map3d', fileName);
        if (!fs.existsSync(jsFile)) {
          sendJson(res, 404, { error: `Map module not found: ${fileName}` });
          return;
        }
        const stat = fs.statSync(jsFile);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Length': stat.size,
          'Cache-Control': 'public, max-age=86400',
        });
        fs.createReadStream(jsFile).pipe(res);
        return;
      }
    }

    if (req.method === 'GET' && pathname === '/api/progress') {
      sendJson(res, 200, remote ? clientProgress() : getProgressSnapshot());
      return;
    }

    // --- VODKA Zero-CLI Setup, Deploy, Diagnostics, ViceTrace & Companion APIs ---
    if (req.method === 'POST' && pathname === '/api/saves/connect') {
      if (req.headers['x-save-import'] !== 'connect' || !enableSaveWatcher) {
        sendJson(res, 403, { ok: false, error: 'Open Setup on the tracker PC.' });
        return;
      }
      const bridge = path.join(__dirname, 'save_parser_bridge.py');
      execFile(options.pythonExe || defaultPython, [bridge, '--connect-saves'],
        { timeout: 35000, windowsHide: true }, async (error, stdout) => {
          try {
            if (error || !JSON.parse(stdout).ok) throw new Error('connect');
            await saveWatcher.refreshSave();
            sendJson(res, 200, { ok: true, importStatus: saveWatcher.importStatus });
          } catch {
            sendJson(res, 502, { ok: false, error: 'Save import unavailable. Check the connection and local setup.' });
          }
        });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/vodka/config') {
      const httpAddr = httpServer.address();
      const wsAddr = wss.address();
      sendJson(res, 200, {
        ...detectVodkaEnvironment(options.configPath, options.rootDir || ROOT_DIR),
        mockRunning,
        importStatus: saveWatcher.importStatus,
        pluginSync: pluginSyncState,
        network: getLanUrls(httpAddr ? httpAddr.port : httpPort, wsAddr ? wsAddr.port : wsPort),
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vodka/config') {
      try {
        const body = await readJsonBody(req);
        saveConfig(body, options.configPath);
        delete updateCheckCache.stable;
        delete updateCheckCache.beta;
        const syncRes = enableAutoPluginSync ? runAutoPluginSync(true) : pluginSyncState;
        const env = detectVodkaEnvironment(options.configPath, options.rootDir || ROOT_DIR);
        if (enableSaveWatcher && typeof body.saveDir === 'string' &&
            (saveWatcher.saveDirs.length !== (env.detected.saveDir ? 1 : 0) ||
             saveWatcher.saveDirs[0] !== (env.detected.saveDir || undefined))) {
          await saveWatcher.setDirectory(env.detected.saveDir);
        }
        sendJson(res, 200, { ok: true, ...env, pluginSync: syncRes });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/vodka/list-dirs') {
      try {
        const dirParam = parsedUrl.searchParams.get('dir') || '';
        const result = listDirectories(dirParam);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vodka/browse') {
      try {
        const body = await readJsonBody(req);
        const result = await browseFolderDialog(body.title || 'Select folder', body.initialPath || '');
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vodka/deploy') {
      try {
        const body = await readJsonBody(req);
        const env = detectVodkaEnvironment();
        const vodkaDir = body.vodkaDir || env.detected.vodkaDir;
        const runtimeMode = body.runtimeMode || env.detected.runtimeMode || 'vodka';
        if (!vodkaDir) {
          sendJson(res, 400, { ok: false, error: 'VODKA / LARPCity folder is not set. Pick your folder first.' });
          return;
        }
        const result = await runDeploy({
          vodkaDir,
          runtimeMode,
          mode: body.mode || 'all',
          dryRun: Boolean(body.dryRun),
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vodka/diagnose') {
      try {
        const body = await readJsonBody(req);
        const env = detectVodkaEnvironment();
        const result = await runDiagnose({
          vodkaDir: body.vodkaDir || env.detected.vodkaDir || '',
          gameDir: body.gameDir || env.detected.gameDir || '',
          runtimeMode: body.runtimeMode || env.detected.runtimeMode || 'vodka',
          saveDir: body.saveDir || env.detected.saveDir || '',
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vodka/vicetrace') {
      try {
        const body = await readJsonBody(req, 8 * 1024 * 1024);
        if (!body.content || typeof body.content !== 'string') {
          sendJson(res, 400, { ok: false, error: 'Missing ViceTrace.log content' });
          return;
        }
        const result = await parseViceTraceContent(body.content);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/data/extended') {
      const extData = await loadExtendedCatalog();
      sendJson(res, 200, extData);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/game/waypoint') {
      try {
        const body = await readJsonBody(req);
        const wx = Number(body.x);
        const wy = Number(body.y);
        const wz = Number.isFinite(Number(body.z)) ? Number(body.z) : 20;
        if (!Number.isFinite(wx) || !Number.isFinite(wy)) {
          sendJson(res, 400, { ok: false, error: 'Numeric x and y coordinates are required' });
          return;
        }
        activeWaypoint = {
          x: wx,
          y: wy,
          z: wz,
          name: body.name ? String(body.name).slice(0, 120) : 'Custom Waypoint',
          ts: Date.now(),
        };
        await sendCommandToPlugin({ cmd: 'set_waypoint', x: wx, y: wy, z: wz });
        broadcast({ type: 'waypoint_updated', waypoint: activeWaypoint, ts: Date.now() });
        const gameLive = Boolean(lastTelemetryAt && Date.now() - lastTelemetryAt < 10000);
        const pluginOutdated = Boolean(detectVodkaEnvironment().detected.pluginOutdated);
        sendJson(res, 200, { ok: true, waypoint: activeWaypoint, gameLive, pluginOutdated });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'DELETE' && pathname === '/api/game/waypoint') {
      forgetWaypoint();
      await sendCommandToPlugin({ cmd: 'clear_waypoint' });
      sendJson(res, 200, { ok: true, waypoint: null });
      return;
    }

    async function fetchUpdateMetadata({ betaChannel, force = false }) {
      const cacheKey = betaChannel ? 'beta' : 'stable';
      const now = Date.now();
      if (!force && updateCheckCache[cacheKey] && now - updateCheckCache[cacheKey].ts < 5 * 60 * 1000) {
        return updateCheckCache[cacheKey].data;
      }
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 10000);
      try {
        const targetUrl = betaChannel ? GITHUB_RELEASES_LIST_URL : GITHUB_RELEASE_LATEST_URL;
        const ghRes = await fetch(targetUrl, {
          headers: { 'User-Agent': 'LootGoblinTracker/' + APP_VERSION, Accept: 'application/vnd.github+json' },
          signal: ac.signal,
        });
        if (!ghRes.ok) throw new Error(`HTTP ${ghRes.status}`);
        const rawJson = await ghRes.json();

        const pickReleaseInfo = (rel) => {
          if (!rel) return null;
          const tag = String(rel.tag_name || '').replace(/^v/i, '');
          const assets = Array.isArray(rel.assets) ? rel.assets : [];
          const zipAsset = assets.find((a) => /LootGoblinTracker-Portable\.zip$/i.test(String(a?.name || '')))
            || assets.find((a) => /\.zip$/i.test(String(a?.name || '')));
          const sumAsset = assets.find((a) => /^SHA256SUMS\.txt$/i.test(String(a?.name || '')));
          return {
            tag,
            url: rel.html_url,
            prerelease: Boolean(rel.prerelease),
            downloadUrl: zipAsset ? zipAsset.browser_download_url : null,
            downloadSize: zipAsset ? Number(zipAsset.size) || 0 : 0,
            checksumUrl: sumAsset ? sumAsset.browser_download_url : null,
          };
        };

        let bestRel = null;
        if (Array.isArray(rawJson)) {
          for (const rel of rawJson) {
            if (!rel || rel.draft) continue;
            const info = pickReleaseInfo(rel);
            if (!info || !info.tag) continue;
            if (!bestRel || compareSemver(info.tag, bestRel.tag) > 0) {
              bestRel = info;
            }
          }
        } else if (rawJson && typeof rawJson === 'object') {
          bestRel = pickReleaseInfo(rawJson);
        }

        const latestVersion = (bestRel && bestRel.tag) || APP_VERSION;
        const updateAvailable = Boolean(latestVersion && compareSemver(latestVersion, APP_VERSION) > 0);
        const downloadUrl = (bestRel && bestRel.downloadUrl) || null;
        const payload = {
          currentVersion: APP_VERSION,
          latestVersion,
          updateAvailable,
          isPrerelease: Boolean(bestRel && bestRel.prerelease),
          betaChannel,
          checkedAt: now,
          error: null,
          releaseUrl: (bestRel && bestRel.url) || 'https://github.com/Matotoru/LootGoblinTracker/releases/latest',
          downloadUrl,
          downloadSize: (bestRel && bestRel.downloadSize) || 0,
          checksumUrl: (bestRel && bestRel.checksumUrl) || null,
          canSelfUpdate: Boolean(downloadUrl),
        };
        updateCheckCache[cacheKey] = { ts: now, data: payload };
        return payload;
      } finally {
        clearTimeout(timer);
      }
    }

    if (req.method === 'GET' && pathname === '/api/app/update-check') {
      const cfg = loadConfig(options.configPath);
      const chParam = parsedUrl.searchParams.get('channel');
      const force = parsedUrl.searchParams.get('force') === '1';
      const betaChannel = Boolean(chParam === 'beta' || (chParam !== 'stable' && cfg.betaChannel));
      try {
        const payload = await fetchUpdateMetadata({ betaChannel, force });
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 200, {
          currentVersion: APP_VERSION,
          latestVersion: APP_VERSION,
          updateAvailable: false,
          isPrerelease: APP_VERSION.includes('-beta'),
          betaChannel,
          checkedAt: Date.now(),
          error: err && err.message ? err.message : 'GitHub unreachable',
          releaseUrl: 'https://github.com/Matotoru/LootGoblinTracker/releases/latest',
          downloadUrl: null,
          downloadSize: 0,
          checksumUrl: null,
          canSelfUpdate: false,
        });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/app/self-update/status') {
      sendJson(res, 200, selfUpdater.getStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/app/self-update') {
      try {
        const body = await readJsonBody(req);
        let downloadUrl = body.downloadUrl || '';
        let checksumUrl = body.checksumUrl || '';
        let targetVersion = body.targetVersion || '';
        const dryRun = Boolean(body.dryRun);

        if (!downloadUrl) {
          const cfg = loadConfig(options.configPath);
          const betaChannel = Boolean(cfg.betaChannel);
          const meta = await fetchUpdateMetadata({ betaChannel, force: true });
          downloadUrl = meta.downloadUrl || '';
          checksumUrl = checksumUrl || meta.checksumUrl || '';
          targetVersion = targetVersion || meta.latestVersion || '';
        }

        if (!downloadUrl) {
          sendJson(res, 400, { ok: false, error: 'No portable ZIP download URL found for release.' });
          return;
        }

        const cur = selfUpdater.getStatus();
        if (cur.state !== 'idle' && cur.state !== 'error') {
          sendJson(res, 409, { ok: false, error: 'Update is already in progress.', status: cur });
          return;
        }

        selfUpdater.startUpdate({ downloadUrl, checksumUrl, targetVersion, dryRun }).catch((err) => {
          console.error('[self-updater] Update failed:', err && err.message ? err.message : err);
        });

        sendJson(res, 202, { ok: true, status: selfUpdater.getStatus() });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'Failed to start self-update' });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/network') {
      const httpAddr = httpServer.address();
      const wsAddr = wss.address();
      sendJson(res, 200, getLanUrls(httpAddr ? httpAddr.port : httpPort, wsAddr ? wsAddr.port : wsPort));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/mock/status') {
      sendJson(res, 200, { running: mockRunning });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/mock/toggle') {
      try {
        const body = await readJsonBody(req);
        const desired = typeof body.running === 'boolean' ? body.running : !mockRunning;
        if (desired && !mockRunning) {
          const activeUdp = udpSocket.address() ? udpSocket.address().port : udpPort;
          mockRunner = startMockPlayer({ host: '127.0.0.1', udpPort: activeUdp, intervalMs: 150 });
          mockRunning = true;
        } else if (!desired && mockRunning) {
          if (mockRunner) mockRunner.stop();
          mockRunner = null;
          mockRunning = false;
        }
        sendJson(res, 200, { ok: true, running: mockRunning });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      serveDashboardStatic(req, res, pathname);
      return;
    }

    sendJson(res, 404, { error: 'Endpoint not found', path: pathname });
  });

  function start() {
    return new Promise((resolve, reject) => {
      let pending = 3;
      let settled = false;

      const onError = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const onReady = () => {
        pending -= 1;
        if (pending === 0 && !settled) {
          settled = true;
          if (enableSaveWatcher) {
            saveWatcher.start();
          }
          if (enableAutoPluginSync) {
            const syncRes = runAutoPluginSync(false);
            if (syncRes.status === 'updated' && syncRes.updatedFiles.length > 0) {
              console.log(`[plugin-sync] Auto-updated (${syncRes.runtimeMode}): ${syncRes.updatedFiles.join(', ')}`);
            } else if (syncRes.status === 'locked' && syncRes.lockedFiles.length > 0) {
              console.log(`[plugin-sync] Pending game close to update: ${syncRes.lockedFiles.map((f) => f.file).join(', ')}`);
            }
          }
          resolve({
            host,
            httpPort: httpServer.address().port,
            wsPort: wss.address().port,
            udpPort: udpSocket.address().port,
          });
        }
      };

      httpServer.once('error', onError);
      wss.once('error', onError);
      udpSocket.once('error', onError);

      httpServer.listen(httpPort, bindHost, onReady);
      if (wss.address()) {
        onReady();
      } else {
        wss.once('listening', onReady);
      }
      udpSocket.bind(udpPort, host, onReady);
    });
  }

  function stop() {
    if (pluginSyncRetryTimer) {
      clearInterval(pluginSyncRetryTimer);
      pluginSyncRetryTimer = null;
    }
    if (mockRunner) {
      mockRunner.stop();
      mockRunner = null;
      mockRunning = false;
    }
    saveWatcher.stop();
    const closers = [
      new Promise((resolve) => {
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {
            // ignore
          }
        }
        wss.close(() => resolve());
      }),
      new Promise((resolve) => {
        httpServer.close(() => resolve());
      }),
      new Promise((resolve) => {
        try {
          udpSocket.close(() => resolve());
        } catch {
          resolve();
        }
      }),
    ];
    return Promise.all(closers);
  }

  return {
    start,
    stop,
    httpServer,
    wss,
    udpSocket,
    saveWatcher,
    dataCatalog,
    getCalibration: () => calibration,
    getProgressSnapshot,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const noBrowser = args.includes('--no-browser') || process.env.NO_BROWSER === '1';
  const cfg = loadConfig();
  const bindHost = cfg.lanAccess !== false ? '0.0.0.0' : DEFAULT_HOST;
  const srv = createServer({ bindHost });
  srv
    .start()
    .then((info) => {
      const localUrl = `http://127.0.0.1:${info.httpPort}`;
      const lanInfo = getLanUrls(info.httpPort, info.wsPort);
      console.log(`[server] HTTP API + Dashboard: ${localUrl}`);
      if (lanInfo.lan.length > 0) {
        console.log(`[server] Phone/Tablet LAN URL: ${lanInfo.primaryLanUrl}`);
      }
      console.log(`[server] WebSocket broadcast : ws://127.0.0.1:${info.wsPort}`);
      console.log(`[server] UDP telemetry ingest: udp://${info.host}:${info.udpPort}`);

      if (!noBrowser && cfg.autoOpenBrowser !== false) {
        console.log(`[server] Opening browser at ${localUrl} ...`);
        openBrowser(localUrl);
      }

      // Silent background map-data update check (max once per 12 hours, safe offline)
      setTimeout(() => {
        checkAndUpdateMapData({ force: false })
          .then((res) => {
            if (res && res.updated) {
              console.log('[updater] Fresh map data downloaded:\n' + res.output);
            }
          })
          .catch(() => {});
      }, 5000).unref();
    })
    .catch((err) => {
      console.error(`[server] Failed to start: ${err.message}`);
      process.exit(1);
    });

  const shutdown = () => {
    srv.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createServer,
  DEFAULT_HOST,
  DEFAULT_HTTP_PORT,
  DEFAULT_WS_PORT,
  DEFAULT_UDP_PORT,
};
