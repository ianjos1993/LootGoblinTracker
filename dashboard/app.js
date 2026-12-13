/* GTA VI (VODKA) 100% Auto-Tracker — Local Dashboard Application */
(() => {
  'use strict';

  const WS_HOST = window.location.hostname || '127.0.0.1';
  const localDashboard = ['localhost', '127.0.0.1'].includes(WS_HOST);
  const WS_PORT = Number(document.querySelector('meta[name="lootgoblin-ws-port"]')?.content) || 8765;
  const WS_URL = `ws://${WS_HOST}:${WS_PORT}`;
  const WORLD_PER_CRS = 64; // Matches hd_map_layer.js (1 Leaflet CRS unit = 64 game metres)
  const LAND_WORLD = { xMin: -11344, xMax: 4072, yMin: -9680, yMax: 11216 };
  const MAX_TRAIL_POINTS = 250;
  const CLUSTER_THRESHOLD = 450;
  const CLUSTER_CELL_PX = 42;
  // Permanent infrastructure & repeatable POIs that NEVER hide under "Hide Found"
  const PERMANENT_SUBCATS = new Set([
    'safehouses', 'garages', 'mod-shops', 'pay-n-spray', 'gas-stations', 'fuel-pumps',
    'car-washes', 'chargers', 'bus-stops', 'trains', 'ferries', 'airports', 'helipads',
    'rentals', 'car-dealerships', 'vehicle-spawns', 'gun-stores', 'armor-spawns',
    'clothes', 'footwear', 'hair', 'tattoos', 'electronics',
    'convenience', 'fast-food', 'cafes', 'liquor', 'bars', 'street-food',
    'fishing', 'golf', 'hoops', 'pool', 'races', 'shooting-ranges', 'arcade',
    'drone-races', 'gyms', 'clubs', 'meditations', 'car-meets', 'atms', 'banks',
    'big-banks', 'payday-loans', 'pawn-shops', 'safes',
    'marinas', 'parking-garages', 'cinemas', 'cities-towns', 'fire-stations', 'hospitals',
    'local-landmarks', 'police-stations'
  ]);

  const CATEGORY_COLORS = {
    landmarks: '#00f0ff',
    businesses: '#ff2e93',
    activities: '#ffb703'
  };

  const REGION_CHIP_MATCHERS = {
    'vice-city': /vice|beach|ocean|starfish|prawn|washington|littlecuba|southside|wynwood|venetian|biscayne|hamlet/,
    'port-gellhorn': /gellhorn|watson|saber|grayson|harrison|port/,
    'leonida-keys': /key|gator|quays|kenton|lento|waning|capri|gloriana/,
    'mount-kalaga': /kalaga|richardbarebone|valdemar|lummox|kelly|mariana/,
    'ambrosia': /ambrosia|leonard|redhill/,
    'grassrivers': /grassrivers|buckskin|swamp/
  };

  const state = {
    ws: null,
    wsReconnectAttempt: 0,
    wsPingTimer: null,
    wsReconnectTimer: null,

    markers: [],
    thresholds: [],
    catalog: {
      collectibles: [],
      vehicles: [],
      gang_operations: [],
      robberies: [],
      weapons: []
    },
    gangDetails: {},
    liveChecklist: { counts: {}, checklist: null },
    exploredRegions: { visited: [], visitedCount: 0, totalNamed: 52 },
    extendedData: { regions: [], challenges: { categories: [], known: [], of: 80 }, trophies: [], animals: [], sideMissions: [] },
    extendedProgress: { challenges: null, animals: [], sideMissions: [] },
    lastTelemetryAt: 0,
    soundEnabled: localStorage.getItem('lootgoblin_sound') !== '0',
    audioCtx: null,
    trailEnabled: true,
    routeMode: false,
    routePoints: [],
    routeLayer: null,
    activeWaypoint: null,
    waypointLayer: null,
    customPins: [],
    allSubcatKeys: new Set(),
    lastServerProgress: null,
    progressMap: new Map(), // itemKey -> record

    activeRegion: 'all',
    activeCategories: new Set(['landmarks', 'businesses', 'activities']),
    activeTab: 'collectibles',
    searchQuery: '',
    statusFilter: 'all',
    subcatFilter: 'all',
    renderedRowsLimit: 300,

    followPlayer: false,
    tilesEnabled: true,
    calibration: null,
    calibrating: false,
    calibPoints: [],
    lastTelemetry: null,
    trail: [], // array of { u, v }

    // Map engine references (Leaflet or Canvas fallback)
    useLeaflet: false,
    map: null,
    tileLayer: null,
    canvasMarkerLayer: null,
    playerMarker: null,
    trailPolyline: null,
    calibLayer: null,

    // Canvas fallback state
    canvas: null,
    ctx: null,
    cam: { x: 0.5, y: 0.5, scale: 1 }
  };

  // --- Utilities ---

  function normalizeHash(h) {
    if (!h) return '';
    let s = String(h).trim().toLowerCase().replace(/^0x/, '');
    if (/^[0-9a-f]{9,16}$/.test(s) && /^0+$/.test(s.slice(0, s.length - 8))) {
      s = s.slice(-8);
    }
    if (/^[0-9a-f]{1,8}$/.test(s)) {
      return s.padStart(8, '0');
    }
    return s;
  }

  function makeItemKey(category, hashOrId) {
    return `${category}:${normalizeHash(hashOrId)}`;
  }

  function joaat32Hex(str) {
    let h = 0;
    const s = String(str || '').toLowerCase();
    for (let i = 0; i < s.length; i += 1) {
      const b = s.charCodeAt(i) & 0xff;
      h = (h + b) >>> 0;
      h = (h + (h << 10)) >>> 0;
      h = (h ^ (h >>> 6)) >>> 0;
    }
    h = (h + (h << 3)) >>> 0;
    h = (h ^ (h >>> 11)) >>> 0;
    h = (h + (h << 15)) >>> 0;
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function showToast(message) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  async function fetchJsonSafe(url) {
    try {
      // Older releases cached map JSON for a day, including vehicles without class data.
      const res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      return await res.json();
    } catch (_err) {
      return null;
    }
  }

  async function fetchCompletionThresholds() {
    const apiData = await fetchJsonSafe('/api/data/thresholds');
    const apiRows = Array.isArray(apiData) ? apiData : apiData?.thresholds;
    if (Array.isArray(apiRows) && apiRows.length > 0) return apiData;
    return fetchJsonSafe('/completion-100-thresholds.json');
  }

  function applyAffineMatrix(matrix, x, y) {
    if (!matrix) return null;
    if (Array.isArray(matrix)) {
      if (matrix.length === 2 && Array.isArray(matrix[0]) && Array.isArray(matrix[1])) {
        const [a, b, tx] = matrix[0];
        const [c, d, ty] = matrix[1];
        return { u: a * x + b * y + tx, v: c * x + d * y + ty };
      }
      if (matrix.length >= 6) {
        const [a, b, tx, c, d, ty] = matrix;
        return { u: a * x + b * y + tx, v: c * x + d * y + ty };
      }
    } else if (typeof matrix === 'object') {
      const a = Number(matrix.a ?? matrix.m00 ?? 0);
      const b = Number(matrix.b ?? matrix.m01 ?? 0);
      const d = Number(matrix.d ?? matrix.m11 ?? 0);
      if ('e' in matrix && 'f' in matrix) {
        return {
          u: a * x + b * y + Number(matrix.e),
          v: Number(matrix.c ?? 0) * x + d * y + Number(matrix.f)
        };
      }
      if ('tx' in matrix && 'ty' in matrix) {
        return {
          u: a * x + b * y + Number(matrix.tx),
          v: Number(matrix.c ?? matrix.m10 ?? 0) * x + d * y + Number(matrix.ty)
        };
      }
    }
    return null;
  }

  function resolveMapPos(telemetry) {
    if (!telemetry) return null;
    if (telemetry.map_pos && Number.isFinite(telemetry.map_pos.u) && Number.isFinite(telemetry.map_pos.v)) {
      return { u: telemetry.map_pos.u, v: telemetry.map_pos.v };
    }
    const pos = telemetry.pos || (Number.isFinite(telemetry.x) && Number.isFinite(telemetry.y) ? { x: telemetry.x, y: telemetry.y } : null);
    if (pos && state.calibration && state.calibration.matrix) {
      return applyAffineMatrix(state.calibration.matrix, pos.x, pos.y);
    }
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      return {
        u: Math.max(0, Math.min(1, (pos.x - LAND_WORLD.xMin) / (LAND_WORLD.xMax - LAND_WORLD.xMin))),
        v: Math.max(0, Math.min(1, (LAND_WORLD.yMax - pos.y) / (LAND_WORLD.yMax - LAND_WORLD.yMin))),
        wx: pos.x,
        wy: pos.y
      };
    }
    return null;
  }

  function worldToLatLng(wx, wy) {
    return [wy / WORLD_PER_CRS, wx / WORLD_PER_CRS];
  }

  function uvToLatLng(u, v) {
    const wx = LAND_WORLD.xMin + u * (LAND_WORLD.xMax - LAND_WORLD.xMin);
    const wy = LAND_WORLD.yMax - v * (LAND_WORLD.yMax - LAND_WORLD.yMin);
    return worldToLatLng(wx, wy);
  }

  function latLngToUv(latlng) {
    const wx = latlng.lng * WORLD_PER_CRS;
    const wy = latlng.lat * WORLD_PER_CRS;
    return {
      u: Math.max(0, Math.min(1, (wx - LAND_WORLD.xMin) / (LAND_WORLD.xMax - LAND_WORLD.xMin))),
      v: Math.max(0, Math.min(1, (LAND_WORLD.yMax - wy) / (LAND_WORLD.yMax - LAND_WORLD.yMin)))
    };
  }

  // --- Map Initialization (Leaflet + Neon Grid + gtadb.org Tiles, or Canvas Fallback) ---

  function initMap() {
    const container = document.getElementById('map');
    if (!container) return;

    if (typeof window.L !== 'undefined') {
      initLeafletMap(container);
    } else {
      initCanvasFallbackMap(container);
    }
  }

  function initLeafletMap(container) {
    state.useLeaflet = true;
    const L = window.L;

    const bounds = [
      worldToLatLng(LAND_WORLD.xMin, LAND_WORLD.yMin),
      worldToLatLng(LAND_WORLD.xMax, LAND_WORLD.yMax)
    ];
    const map = L.map(container, {
      crs: L.CRS.Simple,
      minZoom: -0.5,
      maxZoom: 6,
      zoomSnap: 0.25,
      attributionControl: false,
      maxBounds: [
        worldToLatLng(LAND_WORLD.xMin - 4000, LAND_WORLD.yMin - 4000),
        worldToLatLng(LAND_WORLD.xMax + 4000, LAND_WORLD.yMax + 4000)
      ]
    });

    const attachHdLayer = () => {
      if (!window.LeonidaHDMap || state.hdLayerAttached) return;
      state.hdLayerAttached = true;
      state.tileLayer = window.LeonidaHDMap.createLeafletLayer(L, 'map');
      state.tileLayer.addTo(map);
      container.style.background = window.LeonidaHDMap.getOceanColor('map');
    };

    if (window.LeonidaHDMap) {
      attachHdLayer();
    } else {
      window.addEventListener('leonida-hd-map-ready', attachHdLayer, { once: true });
    }

    map.fitBounds(bounds);

    state.routeLayer = L.layerGroup().addTo(map);
    state.waypointLayer = L.layerGroup().addTo(map);
    state.canvasMarkerLayer = createCanvasMarkerLayer(L).addTo(map);
    state.calibLayer = L.layerGroup().addTo(map);
    state.latestUpdateInfo = null;
    state.lastNotifiedPluginSync = '';
    state.trailPolyline = L.polyline([], {
      className: 'player-trail',
      color: '#00f0ff',
      weight: 2.5,
      opacity: 0.85,
      dashArray: '4 4'
    }).addTo(map);

    map.on('moveend zoomend', () => {
      if (state.canvasMarkerLayer) {
        state.canvasMarkerLayer.redrawNow();
      }
    });

    map.on('click', (e) => {
      if (state.calibrating) {
        const uv = latLngToUv(e.latlng);
        captureCalibrationPoint(uv.u, uv.v);
        return;
      }
      if (state.canvasMarkerLayer) {
        const hit = state.canvasMarkerLayer.hitTestContainerPoint(e.containerPoint);
        if (hit) {
          state.canvasMarkerLayer.hideTooltip();
          if (hit.type === 'cluster') {
            const nextZoom = Math.min(map.getMaxZoom(), map.getZoom() + 1.5);
            map.setView(hit.latlng, nextZoom, { animate: true });
            return;
          }
          if (hit.type === 'pin') {
            if (state.routeMode) {
              const wx = Number.isFinite(hit.m.wx) ? hit.m.wx : hit.latlng[1] * WORLD_PER_CRS;
              const wy = Number.isFinite(hit.m.wy) ? hit.m.wy : hit.latlng[0] * WORLD_PER_CRS;
              appendRoutePoint({ wx, wy, latlng: L.latLng(hit.latlng[0], hit.latlng[1]), label: hit.m.name || 'Stop' });
              return;
            }
            const svgHtml = window.GTA6Icons
              ? window.GTA6Icons.getMarkerSvg(hit.m)
              : `<span style="display:block;width:10px;height:10px;border-radius:50%;background:${CATEGORY_COLORS[hit.m.category] || '#00f0ff'}"></span>`;
            openMarkerPopup(hit.m, hit.latlng, svgHtml);
            return;
          }
        }
      }
      if (state.routeMode) {
        const wx = e.latlng.lng * WORLD_PER_CRS;
        const wy = e.latlng.lat * WORLD_PER_CRS;
        appendRoutePoint({ wx, wy, latlng: e.latlng, label: 'Map Point' });
      }
    });

    map.on('contextmenu', (e) => {
      if (state.calibrating) return;
      L.DomEvent.preventDefault(e);
      const wx = e.latlng.lng * WORLD_PER_CRS;
      const wy = e.latlng.lat * WORLD_PER_CRS;
      const title = window.prompt('Custom note pin title:', 'My Note');
      if (!title || !title.trim()) return;
      const desc = window.prompt('Optional note description:', '') || '';
      addCustomPin(title.trim(), desc.trim(), wx, wy);
    });

    state.map = map;
    if (localDashboard && new URLSearchParams(window.location.search).has('qa')) {
      window.__qaClickCanvasPin = () => {
        const pin = state.canvasMarkerLayer?.getStats()?.firstPinClientPos;
        if (!pin) return null;
        const rect = map.getContainer().getBoundingClientRect();
        const containerPoint = L.point(pin.x - rect.left, pin.y - rect.top);
        const hit = state.canvasMarkerLayer.hitTestContainerPoint(containerPoint);
        if (hit?.type !== 'pin') return { type: hit?.type || 'none' };
        map.fire('click', { containerPoint, latlng: map.containerPointToLatLng(containerPoint) });
        return { type: hit.type, name: hit.m?.name || '' };
      };
      window.__qaCloseSocket = () => state.ws?.close();
    }
  }

  function initCanvasFallbackMap(container) {
    state.useLeaflet = false;
    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    container.innerHTML = '';
    container.appendChild(canvas);

    state.canvas = canvas;
    state.ctx = canvas.getContext('2d');

    const resize = () => {
      const rect = container.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width));
      canvas.height = Math.max(1, Math.floor(rect.height));
      renderCanvasMap();
    };
    window.addEventListener('resize', resize);
    resize();

    let dragging = false;
    let dragStart = null;
    let moved = false;

    canvas.addEventListener('mousedown', (e) => {
      dragging = true;
      moved = false;
      dragStart = { x: e.clientX, y: e.clientY, camX: state.cam.x, camY: state.cam.y };
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging || !dragStart) return;
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 4) moved = true;
      const minDim = Math.min(canvas.width, canvas.height) * state.cam.scale;
      state.cam.x = dragStart.camX - dx / Math.max(1, minDim);
      state.cam.y = dragStart.camY - dy / Math.max(1, minDim);
      renderCanvasMap();
    });
    window.addEventListener('mouseup', () => {
      dragging = false;
      dragStart = null;
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      state.cam.scale = Math.max(0.5, Math.min(12, state.cam.scale * factor));
      renderCanvasMap();
    }, { passive: false });

    canvas.addEventListener('click', (e) => {
      if (moved || !state.calibrating) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const minDim = Math.min(canvas.width, canvas.height) * state.cam.scale;
      const u = (px - canvas.width / 2) / minDim + state.cam.x;
      const v = (py - canvas.height / 2) / minDim + state.cam.y;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        captureCalibrationPoint(u, v);
      }
    });
  }

  function renderCanvasMap() {
    if (state.useLeaflet || !state.canvas || !state.ctx) return;
    const ctx = state.ctx;
    const w = state.canvas.width;
    const h = state.canvas.height;
    const minDim = Math.min(w, h) * state.cam.scale;

    const toScreen = (u, v) => ({
      x: (u - state.cam.x) * minDim + w / 2,
      y: (v - state.cam.y) * minDim + h / 2
    });

    ctx.fillStyle = '#070911';
    ctx.fillRect(0, 0, w, h);

    // Tactical grid
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.1)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const p1 = toScreen(t, 0);
      const p2 = toScreen(t, 1);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      const q1 = toScreen(0, t);
      const q2 = toScreen(1, t);
      ctx.beginPath();
      ctx.moveTo(q1.x, q1.y);
      ctx.lineTo(q2.x, q2.y);
      ctx.stroke();
    }

    // Filtered markers
    for (const m of getFilteredMarkers()) {
      const p = toScreen(m.x, m.y);
      ctx.fillStyle = CATEGORY_COLORS[m.category] || '#00f0ff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Breadcrumb trail
    if (state.trail.length > 1) {
      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      state.trail.forEach((pt, idx) => {
        const p = toScreen(pt.u, pt.v);
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }

    // Calibration points
    state.calibPoints.forEach((pt, i) => {
      const p = toScreen(pt.map.u, pt.map.v);
      ctx.fillStyle = '#ff2e93';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), p.x, p.y);
    });

    // Player arrow
    const mapPos = resolveMapPos(state.lastTelemetry);
    if (mapPos) {
      const p = toScreen(mapPos.u, mapPos.v);
      const rad = Number(state.lastTelemetry?.heading_rad || 0);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(rad);
      ctx.fillStyle = '#ff2e93';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(8, 9);
      ctx.lineTo(0, 4);
      ctx.lineTo(-8, 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // --- Markers Rendering ---

  function getPinCatalogCategory(m) {
    if (m.catId === 'cards') return 'collectibles';
    if (m.subcatKey === 'operations') return 'gang_operations';
    if (['stunt-jumps', 'under-bridges', 'knife-flights', 'base-jumps'].includes(m.subcatKey)) return 'stunts';
    if (m.subcatKey === 'meditations') return 'meditations';
    if (['hoops', 'doubloons', 'watches', 'wyman', 'street-art', 'book-swaps', 'style-magazines', 'reading'].includes(m.subcatKey)) {
      return 'collectibles';
    }
    return m.category || 'landmarks';
  }

  function jumpToMapMarker(m, zoomFloor = 3.25) {
    if (!m) return;
    const ws = document.getElementById('workspace');
    if (ws && ws.getAttribute('data-view') === 'catalog') {
      ws.setAttribute('data-view', 'split');
      document.querySelectorAll('.view-switcher button').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-view') === 'split');
      });
      if (state.map) state.map.invalidateSize(false);
    }
    if (state.activeRegion && state.activeRegion !== 'all') {
      const mRegion = String(m.region || '').toLowerCase();
      const rx = REGION_CHIP_MATCHERS[state.activeRegion];
      const matchesActive = mRegion && (rx ? rx.test(mRegion) : mRegion === state.activeRegion);
      if (!matchesActive) {
        state.activeRegion = 'all';
        saveFilters();
        document.querySelectorAll('.chip[data-region]').forEach((chip) => {
          chip.classList.toggle('active', chip.getAttribute('data-region') === 'all');
        });
      }
    }
    const sk = m.subcatKey || m.catId;
    if (sk && state.activeSubcats && !state.activeSubcats.has(sk)) {
      state.activeSubcats.add(sk);
      saveFilters(true);
      if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
    }
    if (state.map) {
      const targetLatLng = Number.isFinite(m.wx) && Number.isFinite(m.wy)
        ? worldToLatLng(m.wx, m.wy)
        : uvToLatLng(m.x, m.y);
      const nextZoom = Math.max(state.map.getZoom(), zoomFloor);
      state.map.setView(targetLatLng, nextZoom, { animate: false });
      renderMarkers();
      const svgHtml = window.GTA6Icons ? window.GTA6Icons.getMarkerSvg(m) : '';
      openMarkerPopup(m, targetLatLng, svgHtml);
    } else {
      renderMarkers();
    }
  }

  function isMarkerFound(m) {
    const mCat = m.category || 'landmarks';
    const mk = makeItemKey(mCat, normalizeHash(m.id || m.name));
    if (m.catId === 'standouts' && m.gameHash) return isItemCollected('vehicles', m.gameHash);
    if (state.progressMap.get(mk)?.collected) return true;
    if (m.gameHash) {
      const gh = normalizeHash(m.gameHash);
      if (gh) {
        if (state.progressMap.get(makeItemKey(mCat, gh))?.collected) return true;
        const catCat = getPinCatalogCategory(m);
        if (catCat !== mCat && state.progressMap.get(makeItemKey(catCat, gh))?.collected) return true;
      }
    }
    return false;
  }

  function getFilteredMarkers() {
    const base = state.markers.filter((m) => {
      const subKey = m.subcatKey || m.catId;
      if (state.activeSubcats && state.activeSubcats.size > 0) {
        if (!state.activeSubcats.has(subKey)) return false;
      } else if (state.activeSubcats) {
        return false;
      } else if (!state.activeCategories.has(m.category)) {
        return false;
      }
      if (state.hideFound && !PERMANENT_SUBCATS.has(subKey)) {
        if (isMarkerFound(m)) return false;
      }
      if (state.activeRegion !== 'all' && m.region) {
        const mReg = String(m.region).toLowerCase();
        const rx = REGION_CHIP_MATCHERS[state.activeRegion];
        if (rx ? !rx.test(mReg) : mReg !== state.activeRegion) return false;
      }
      return true;
    });
    return state.customPins.length ? [...base, ...state.customPins] : base;
  }

  function classifyLiveSlotKind(label) {
    const s = String(label || '').toLowerCase();
    if (s.includes('safe')) return 'safe';
    if (s.includes('watch')) return 'watch';
    if (s.includes('weapon') || s.includes('variant')) return 'weapon';
    if (s.includes('vehicle') || s.includes('truck')) return 'vehicle';
    return 'other';
  }

  function iconKeyForValuableKind(kind) {
    if (kind === 'weapon') return 'unique_weapon';
    if (kind === 'watch') return 'watch';
    if (kind === 'vehicle') return 'standout_car';
    if (kind === 'safe') return 'safe';
    return 'loot_box';
  }

  function computeOperationKeyValuables(opMarker) {
    if (!opMarker || !Number.isFinite(opMarker.wx) || !Number.isFinite(opMarker.wy)) return [];
    const results = [];
    const safesCoords = [];
    for (const p of state.markers) {
      if (!p || p === opMarker || !Number.isFinite(p.wx) || !Number.isFinite(p.wy)) continue;
      const dx = p.wx - opMarker.wx;
      const dy = p.wy - opMarker.wy;
      if (Math.abs(dx) > 60 || Math.abs(dy) > 60) continue;
      const d = Math.hypot(dx, dy);
      if (d > 60) continue;
      const sub = p.subcatKey || p.catId;
      let kind = null;
      let typeLabel = '';
      if (sub === 'unique-weapons' || (sub === 'weapon-pickups' && /legendary/i.test(p.name || ''))) {
        kind = 'weapon';
        typeLabel = 'Custom weapon';
      } else if (sub === 'watches') {
        kind = 'watch';
        typeLabel = 'Luxury Watch';
      } else if (sub === 'standouts') {
        kind = 'vehicle';
        typeLabel = 'Custom vehicle';
      } else if (sub === 'safes') {
        if (safesCoords.some((s) => Math.hypot(s.wx - p.wx, s.wy - p.wy) < 5)) continue;
        safesCoords.push({ wx: p.wx, wy: p.wy });
        kind = 'safe';
        typeLabel = 'Safe';
      }
      if (!kind) continue;
      results.push({
        kind,
        iconKey: iconKeyForValuableKind(kind),
        typeLabel,
        pin: p,
        dist: d
      });
    }
    const rank = { weapon: 0, watch: 1, vehicle: 2, safe: 3 };
    results.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9) || a.dist - b.dist);
    return results;
  }

  function getHybridOperationValuables(opMarker) {
    const mapVals = computeOperationKeyValuables(opMarker);
    const opHash = opMarker && opMarker.gameHash ? normalizeHash(opMarker.gameHash) : '';
    const liveOp = opHash && state.gangDetails ? state.gangDetails[opHash] || null : null;
    const liveSlots = liveOp && Array.isArray(liveOp.items)
      ? liveOp.items.map((sl) => ({ ...sl, kind: classifyLiveSlotKind(sl.item), matched: false }))
      : [];

    const entries = mapVals.map((mv) => {
      const slot = liveSlots.find((s) => !s.matched && s.kind === mv.kind) || null;
      if (slot) slot.matched = true;
      const rawName = mv.pin.name || mv.typeLabel;
      const name = /^safes?$/i.test(rawName.trim()) && slot && slot.item ? slot.item : rawName;
      const taken = isMarkerFound(mv.pin) || Boolean(slot && slot.taken) || Boolean(liveOp && liveOp.cleared);
      return {
        kind: mv.kind,
        iconKey: mv.iconKey,
        typeLabel: mv.typeLabel,
        name,
        pin: mv.pin,
        taken,
        liveMatched: Boolean(slot)
      };
    });

    for (const s of liveSlots) {
      if (s.matched) continue;
      entries.push({
        kind: s.kind,
        iconKey: iconKeyForValuableKind(s.kind),
        typeLabel: s.item || 'Key Valuable',
        name: s.item || 'Key Valuable',
        pin: null,
        taken: Boolean(s.taken) || Boolean(liveOp && liveOp.cleared),
        liveMatched: true
      });
    }

    const doneCount = entries.filter((e) => e.taken).length;
    return { entries, liveOp, doneCount, totalCount: entries.length };
  }

  function openMarkerPopup(m, latlng, svgHtml) {
    if (!state.map || !window.L) return;
    const L = window.L;
    const isFound = isMarkerFound(m);
    const popupEl = document.createElement('div');
    popupEl.className = 'gta6-popup-card gta6-rich-card';
    const subText = m.subtitle ? `<div class="gta6-popup-subtitle">${escapeHtml(localizedMapMarkerName({name:m.subtitle, category:m.category, sub:m.subcatKey || m.catId}))}</div>` : '';
    const descText = m.desc ? `<p class="gta6-popup-desc">${escapeHtml(localizedMarkerDescription(m.desc, m.subcatKey || m.catId))}</p>` : '';
    const coordsStr = Number.isFinite(m.wx) ? `${Math.round(m.wx)}, ${Math.round(m.wy)}` : `${m.x.toFixed(3)}, ${m.y.toFixed(3)}`;
    const zStr = Number.isFinite(m.wz) ? `${Math.round(m.wz)}m` : '—';
    const hashRow = m.gameHash ? `<div class="gta6-meta-row"><span>Hash</span><strong>${escapeHtml(m.gameHash)}</strong></div>` : '';

    const bannerContent = m.screenshotUrl
      ? `<img class="gta6-card-shot" src="${escapeHtml(m.screenshotUrl)}" alt="${escapeHtml(m.name)}" loading="lazy" onerror="this.style.display='none'" /><div class="gta6-card-banner-icon">${svgHtml}</div>`
      : `<div class="gta6-card-banner-icon">${svgHtml}</div>`;

    popupEl.innerHTML =
      `<div class="gta6-card-banner${m.screenshotUrl ? ' has-shot' : ''}">` +
      `  ${bannerContent}` +
      `  <span class="gta6-card-banner-tag">${escapeHtml(translateMapSection(m.sectionTitle || m.category))}</span>` +
      `</div>` +
      `<div class="gta6-card-body">` +
      `  <div class="gta6-popup-title">${escapeHtml(localizedItemName(m.name, m.category, m.catName))}</div>` +
      `  <div class="gta6-popup-catrow"><span class="gta6-mini-icon">${svgHtml}</span><span>${escapeHtml(translateMapCategory(m.subcatKey || m.catId, m.catName || m.category))}</span></div>` +
      `  ${subText}${descText}` +
      `  <div class="gta6-meta-table">` +
      `    <div class="gta6-meta-row"><span>${escapeHtml(window.LootI18n?.t('coordinates', 'Coords') || 'Coords')}</span><strong>${escapeHtml(coordsStr)}</strong></div>` +
      `    <div class="gta6-meta-row"><span>${escapeHtml(window.LootI18n?.t('elevation', 'Elevation') || 'Elevation')}</span><strong>${escapeHtml(zStr)}</strong></div>` +
      `    ${hashRow}` +
      `  </div>` +
      `  <div class="gta6-kv-host"></div>` +
      `  <div class="gta6-card-actions">` +
      `    <button type="button" class="gta6-found-btn${isFound ? ' is-found' : ''}">${isFound ? '☑ ' + (window.LootI18n?.t('found', 'Found') || 'Found') : '☐ ' + (window.LootI18n?.t('mark_found', 'Mark found') || 'Mark found')}</button>` +
      `    <button type="button" class="gta6-wp-btn" title="${escapeHtml(window.LootI18n?.t('set_waypoint_title', 'Set in-game GPS Waypoint') || 'Set in-game GPS Waypoint')}">📍 ${escapeHtml(window.LootI18n?.t('waypoint', 'Waypoint') || 'Waypoint')}</button>` +
      `    ${m.isCustomPin ? `<button type="button" class="gta6-del-note-btn" title="${escapeHtml(window.LootI18n?.t('delete_note_pin', 'Delete custom note pin') || 'Delete custom note pin')}">🗑</button>` : ''}` +
      `    <button type="button" class="gta6-copy-btn" title="${escapeHtml(window.LootI18n?.t('copy_coordinates', 'Copy coordinates') || 'Copy coordinates')}">⌖</button>` +
      `  </div>` +
      `</div>`;

    const kvHost = popupEl.querySelector('.gta6-kv-host');
    const renderKvHost = () => {
      if (!kvHost) return;
      if (m.subcatKey !== 'operations') {
        kvHost.innerHTML = '';
        return;
      }
      const { entries, liveOp, doneCount, totalCount } = getHybridOperationValuables(m);
      if (totalCount === 0 && !liveOp) {
        kvHost.innerHTML = '';
        return;
      }

      const statusText = liveOp && liveOp.cleared
        ? 'CLEARED'
        : (totalCount > 0 ? `${doneCount}/${totalCount}` : (liveOp.state || 'ACTIVE'));
      const iconChipsHtml = entries.map((e) => {
        const iconSvg = window.GTA6Icons ? window.GTA6Icons.getIconSvg(e.iconKey) : '';
        return `<span class="gta6-kv-icon-chip${e.taken ? ' is-taken' : ''}" title="${escapeHtml(e.name)}">${iconSvg}</span>`;
      }).join('');

      kvHost.innerHTML =
        `<div class="gta6-kv-block">` +
        `  <div class="gta6-kv-header">` +
        `    <div class="gta6-kv-title-wrap">` +
        `      <span class="gta6-kv-title">KEY VALUABLES</span>` +
        `      <span class="gta6-kv-status${(liveOp && liveOp.cleared) || (totalCount > 0 && doneCount === totalCount) ? ' is-done' : ''}">${escapeHtml(statusText)}</span>` +
        `    </div>` +
        `    <div class="gta6-kv-icons">${iconChipsHtml}</div>` +
        `  </div>` +
        `  <div class="gta6-kv-list"></div>` +
        `</div>`;

      const listEl = kvHost.querySelector('.gta6-kv-list');
      if (!listEl) return;
      for (const item of entries) {
        const row = document.createElement('div');
        row.className = `gta6-kv-row${item.taken ? ' is-taken' : ''}`;

        const checkBtn = document.createElement('button');
        checkBtn.type = 'button';
        checkBtn.className = `gta6-kv-check${item.taken ? ' is-taken' : ''}`;
        checkBtn.textContent = item.taken ? '☑' : '☐';
        checkBtn.disabled = !item.pin;
        checkBtn.title = item.pin ? 'Toggle collected' : 'Synced from save file';
        if (item.pin) {
          checkBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const pin = item.pin;
            const nowFound = !isMarkerFound(pin);
            const cat = pin.category || 'collectibles';
            toggleItemProgress({ category: cat, hash: normalizeHash(pin.id || pin.name), name: pin.name }, nowFound, 'manual', null);
            if (pin.gameHash) {
              const gh = normalizeHash(pin.gameHash);
              if (gh) toggleItemProgress({ category: cat, hash: gh, name: pin.name }, nowFound, 'manual', null);
            }
            if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
            renderMarkers();
            renderKvHost();
          });
        }

        const iconSpan = document.createElement('span');
        iconSpan.className = 'gta6-kv-row-icon';
        iconSpan.innerHTML = window.GTA6Icons ? window.GTA6Icons.getIconSvg(item.iconKey) : '';

        const linkBtn = document.createElement('button');
        linkBtn.type = 'button';
        linkBtn.className = 'gta6-kv-link';
        linkBtn.textContent = item.name;
        if (item.pin) {
          linkBtn.title = 'Show item on map';
          linkBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            jumpToMapMarker(item.pin, 3.5);
          });
        } else {
          linkBtn.disabled = true;
        }

        row.append(checkBtn, iconSpan, linkBtn);
        listEl.appendChild(row);
      }
    };
    renderKvHost();

    const foundBtn = popupEl.querySelector('.gta6-found-btn');
    if (foundBtn) {
      foundBtn.addEventListener('click', () => {
        const nowFound = !isMarkerFound(m);
        const cat = m.category || 'landmarks';
        toggleItemProgress({ category: cat, hash: normalizeHash(m.id || m.name), name: m.name }, nowFound, 'manual', null);
        if (m.gameHash) {
          const gh = normalizeHash(m.gameHash);
          if (gh) toggleItemProgress({ category: cat, hash: gh, name: m.name }, nowFound, 'manual', null);
        }
        foundBtn.classList.toggle('is-found', nowFound);
        foundBtn.textContent = nowFound
          ? `☑ ${window.LootI18n?.t('found', 'Found') || 'Found'}`
          : `☐ ${window.LootI18n?.t('mark_found', 'Mark found') || 'Mark found'}`;
        if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
        if (state.hideFound && nowFound && isOneTimeMarker(m)) {
          state.map.closePopup();
        }
        renderMarkers();
      });
    }
    const wpBtn = popupEl.querySelector('.gta6-wp-btn');
    if (wpBtn && !localDashboard) wpBtn.remove();
    if (wpBtn && localDashboard) {
      wpBtn.addEventListener('click', () => {
        const wx = Number.isFinite(m.wx)
          ? m.wx
          : LAND_WORLD.xMin + (Number(m.x) || 0.5) * (LAND_WORLD.xMax - LAND_WORLD.xMin);
        const wy = Number.isFinite(m.wy)
          ? m.wy
          : LAND_WORLD.yMax - (Number(m.y) || 0.5) * (LAND_WORLD.yMax - LAND_WORLD.yMin);
        setGameWaypoint(wx, wy, Number.isFinite(m.wz) ? m.wz : 20, m.name || 'Waypoint');
      });
    }
    const delNoteBtn = popupEl.querySelector('.gta6-del-note-btn');
    if (delNoteBtn && m.isCustomPin) {
      delNoteBtn.addEventListener('click', () => {
        removeCustomPin(m.id);
        state.map?.closePopup();
      });
    }
    const copyBtn = popupEl.querySelector('.gta6-copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(coordsStr).catch(() => {});
        showToast(window.LootI18n?.t('copied_coordinates', 'Copied coords: {coords}', { coords: coordsStr }) || `Copied coords: ${coordsStr}`);
      });
    }

    const popup = L.popup({
      className: 'gta6-dark-popup',
      maxWidth: 310,
      minWidth: 270,
      autoPan: false,
      offset: [0, -12]
    })
      .setLatLng(latlng)
      .setContent(popupEl);
    popup.openOn(state.map);

    // Auto-center map smoothly on the marker + popup card so edge pins never clip or reopen/close
    const zoom = state.map.getZoom();
    const pt = state.map.project(latlng, zoom);
    const offsetY = Math.min(160, Math.round(state.map.getSize().y * 0.2));
    const targetLatLng = state.map.unproject(L.point(pt.x, pt.y - offsetY), zoom);
    state.map.panTo(targetLatLng, { animate: true, duration: 0.3 });
  }

  function createSpriteAtlas(onReadyCallback) {
    const cache = new Map(); // kind -> { normal, found, ready }
    const ICON_SIZE = 24;
    const CANVAS_PX = 56; // 2x Retina (24*2 + padding for baked drop-shadow)
    const DRAW_OFFSET = 4;
    const DRAW_SIZE = 48;
    let rafPending = false;

    const scheduleReady = () => {
      if (rafPending || typeof onReadyCallback !== 'function') return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        onReadyCallback();
      });
    };

    const loadKind = (kind) => {
      if (cache.has(kind)) return cache.get(kind);
      const entry = { normal: null, found: null, ready: false };
      cache.set(kind, entry);
      const svg = window.GTA6Icons ? window.GTA6Icons.getIconSvg(kind) : '';
      if (!svg) return entry;

      const img = new Image();
      img.onload = () => {
        const norm = document.createElement('canvas');
        norm.width = CANVAS_PX;
        norm.height = CANVAS_PX;
        const nctx = norm.getContext('2d');
        if (nctx) {
          nctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
          nctx.shadowBlur = 4;
          nctx.shadowOffsetX = 0;
          nctx.shadowOffsetY = 2;
          nctx.drawImage(img, DRAW_OFFSET, DRAW_OFFSET, DRAW_SIZE, DRAW_SIZE);
        }

        const fnd = document.createElement('canvas');
        fnd.width = CANVAS_PX;
        fnd.height = CANVAS_PX;
        const fctx = fnd.getContext('2d');
        if (fctx) {
          fctx.globalAlpha = 0.36;
          fctx.filter = 'grayscale(50%)';
          fctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
          fctx.shadowBlur = 2;
          fctx.shadowOffsetY = 1;
          fctx.drawImage(img, DRAW_OFFSET, DRAW_OFFSET, DRAW_SIZE, DRAW_SIZE);
        }

        entry.normal = norm;
        entry.found = fnd;
        entry.ready = true;
        scheduleReady();
      };
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      return entry;
    };

    if (window.GTA6Icons && window.GTA6Icons.ICON_SVGS) {
      for (const k of Object.keys(window.GTA6Icons.ICON_SVGS)) {
        loadKind(k);
      }
    }

    return {
      get(kind) {
        return loadKind(kind || 'landmark');
      },
      size() {
        return cache.size;
      },
      drawSizeCss: ICON_SIZE + 4,
    };
  }

  function createCanvasMarkerLayer(L) {
    const HIT_CELL_PX = 28;
    const CANVAS_PAD = 0.5; // Renders 2x viewport width/height so panning never pops in markers

    const LayerClass = L.Layer.extend({
      initialize() {
        this._markers = [];
        this._canvas = null;
        this._ctx = null;
        this._tooltip = null;
        this._hitGrid = new Map();
        this._visiblePinsForStats = [];
        this._stats = { drawnPins: 0, drawnClusters: 0, spriteCount: 0 };
        this._topLeftLatLng = null;
        this._drawZoom = 0;
        this._rafDraw = false;
        this._rafHover = false;
        this._lastMouseEvt = null;
        this._atlas = createSpriteAtlas(() => {
          if (this._map) this._scheduleDraw();
        });
      },

      onAdd(map) {
        this._map = map;
        const canvas = document.createElement('canvas');
        canvas.className = 'gta6-marker-canvas leaflet-zoom-animated';
        this._canvas = canvas;
        this._ctx = canvas.getContext('2d');
        map.getPanes().overlayPane.appendChild(canvas);

        if (!this._tooltip) {
          const tip = document.createElement('div');
          tip.className = 'gta6-canvas-tooltip hidden';
          document.body.appendChild(tip);
          this._tooltip = tip;
        }

        this._boundRedraw = () => this._scheduleDraw();
        this._boundZoomAnim = (e) => this._onZoomAnim(e);
        this._boundMouseMove = (e) => this._onMouseMove(e);
        this._boundHideTip = () => this.hideTooltip();

        map.on('viewreset resize', this._boundRedraw);
        if (map._zoomAnimated) {
          map.on('zoomanim', this._boundZoomAnim);
        }
        map.on('mousemove', this._boundMouseMove);
        map.on('mouseout movestart zoomstart', this._boundHideTip);

        this.redrawNow();
      },

      onRemove(map) {
        this.hideTooltip();
        if (this._canvas && this._canvas.parentNode) {
          this._canvas.parentNode.removeChild(this._canvas);
        }
        if (this._tooltip && this._tooltip.parentNode) {
          this._tooltip.parentNode.removeChild(this._tooltip);
        }
        map.off('viewreset resize', this._boundRedraw);
        map.off('zoomanim', this._boundZoomAnim);
        map.off('mousemove', this._boundMouseMove);
        map.off('mouseout movestart zoomstart', this._boundHideTip);
        this._canvas = null;
        this._ctx = null;
        this._tooltip = null;
        this._map = null;
      },

      setMarkers(markers) {
        this._markers = Array.isArray(markers) ? markers : [];
        this.redrawNow();
      },

      redrawNow() {
        if (!this._map || !this._canvas) return;
        this._draw();
      },

      _scheduleDraw() {
        if (this._rafDraw || !this._map) return;
        this._rafDraw = true;
        requestAnimationFrame(() => {
          this._rafDraw = false;
          if (this._map) this._draw();
        });
      },

      _onZoomAnim(e) {
        if (!this._map || !this._canvas || !this._topLeftLatLng) return;
        const scale = this._map.getZoomScale(e.zoom, this._drawZoom);
        const offset = this._map._latLngToNewLayerPoint(this._topLeftLatLng, e.zoom, e.center);
        L.DomUtil.setTransform(this._canvas, offset, scale);
      },

      _draw() {
        const map = this._map;
        const canvas = this._canvas;
        const ctx = this._ctx;
        if (!map || !canvas || !ctx) return;

        const size = map.getSize();
        if (!size || size.x <= 0 || size.y <= 0) return;

        const padW = Math.round(size.x * CANVAS_PAD);
        const padH = Math.round(size.y * CANVAS_PAD);
        const cssW = size.x + padW * 2;
        const cssH = size.y + padH * 2;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        const targetW = Math.max(1, Math.round(cssW * dpr));
        const targetH = Math.max(1, Math.round(cssH * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;

        const originContainer = L.point(-padW, -padH);
        const topLeftLayerPt = map.containerPointToLayerPoint(originContainer);
        this._topLeftLatLng = map.layerPointToLatLng(topLeftLayerPt);
        this._drawZoom = map.getZoom();
        L.DomUtil.setTransform(canvas, topLeftLayerPt, 1);

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cssW, cssH);

        this._hitGrid.clear();
        this._visiblePinsForStats = [];
        let drawnPins = 0;
        let drawnClusters = 0;

        const viewBounds = map.getBounds();
        const drawBounds = viewBounds.pad(0.55);
        const candidates = [];
        let inViewCount = 0;

        for (const m of this._markers) {
          const latlng = Number.isFinite(m.wx) && Number.isFinite(m.wy)
            ? worldToLatLng(m.wx, m.wy)
            : uvToLatLng(m.x, m.y);
          if (!drawBounds.contains(latlng)) continue;
          if (viewBounds.contains(latlng)) inViewCount += 1;
          candidates.push({ m, latlng });
        }

        const addHit = (entry) => {
          const gx = Math.floor(entry.cx / HIT_CELL_PX);
          const gy = Math.floor(entry.cy / HIT_CELL_PX);
          for (let dx = -1; dx <= 1; dx += 1) {
            for (let dy = -1; dy <= 1; dy += 1) {
              const key = `${gx + dx},${gy + dy}`;
              let bucket = this._hitGrid.get(key);
              if (!bucket) {
                bucket = [];
                this._hitGrid.set(key, bucket);
              }
              bucket.push(entry);
            }
          }
        };

        const drawPin = (m, latlng) => {
          const cp = map.latLngToContainerPoint(latlng);
          const drawX = cp.x - originContainer.x;
          const drawY = cp.y - originContainer.y;
          const isFound = isMarkerFound(m);
          const kind = window.GTA6Icons ? window.GTA6Icons.classifyMarker(m) : 'landmark';
          const sprite = this._atlas.get(kind);
          const imgCanvas = sprite && sprite.ready ? (isFound ? sprite.found : sprite.normal) : null;

          if (imgCanvas) {
            const s = this._atlas.drawSizeCss;
            ctx.drawImage(imgCanvas, drawX - s * 0.5, drawY - s * 0.5, s, s);
          } else {
            ctx.save();
            ctx.globalAlpha = isFound ? 0.36 : 1;
            ctx.fillStyle = CATEGORY_COLORS[m.category] || '#00f0ff';
            ctx.strokeStyle = '#080a0f';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(drawX, drawY, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }

          drawnPins += 1;
          addHit({ type: 'pin', cx: cp.x, cy: cp.y, r: 14, m, latlng });
          if (cp.x >= 20 && cp.x <= size.x - 20 && cp.y >= 20 && cp.y <= size.y - 20) {
            this._visiblePinsForStats.push({ m, latlng });
          }
        };

        const drawCluster = (center, count) => {
          const cp = map.latLngToContainerPoint(center);
          const drawX = cp.x - originContainer.x;
          const drawY = cp.y - originContainer.y;

          ctx.save();
          ctx.fillStyle = 'rgba(13, 16, 26, 0.94)';
          ctx.strokeStyle = '#00f0ff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(drawX, drawY, 14, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.font = '700 11px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(count), drawX, drawY + 0.5);
          ctx.restore();

          drawnClusters += 1;
          addHit({ type: 'cluster', cx: cp.x, cy: cp.y, r: 16, latlng: center, count });
        };

        const zoom = map.getZoom();
        if (inViewCount > CLUSTER_THRESHOLD && zoom < 2.25) {
          const cells = new Map();
          for (const item of candidates) {
            const pt = map.latLngToLayerPoint(item.latlng);
            const cellKey = `${Math.floor(pt.x / CLUSTER_CELL_PX)},${Math.floor(pt.y / CLUSTER_CELL_PX)}`;
            let bucket = cells.get(cellKey);
            if (!bucket) {
              bucket = [];
              cells.set(cellKey, bucket);
            }
            bucket.push(item);
          }
          for (const bucket of cells.values()) {
            if (bucket.length === 1) {
              drawPin(bucket[0].m, bucket[0].latlng);
            } else {
              let sumLat = 0;
              let sumLng = 0;
              for (const it of bucket) {
                sumLat += it.latlng[0];
                sumLng += it.latlng[1];
              }
              drawCluster([sumLat / bucket.length, sumLng / bucket.length], bucket.length);
            }
          }
        } else {
          for (const item of candidates) {
            drawPin(item.m, item.latlng);
          }
        }

        this._stats = {
          drawnPins,
          drawnClusters,
          spriteCount: this._atlas.size(),
        };
      },

      hitTestContainerPoint(cp) {
        if (!cp) return null;
        const key = `${Math.floor(cp.x / HIT_CELL_PX)},${Math.floor(cp.y / HIT_CELL_PX)}`;
        const bucket = this._hitGrid.get(key);
        if (!bucket || !bucket.length) return null;
        // Iterate reverse so topmost drawn marker wins
        let best = null;
        let bestDist = Infinity;
        for (let i = bucket.length - 1; i >= 0; i -= 1) {
          const entry = bucket[i];
          const curCp = this._map ? this._map.latLngToContainerPoint(entry.latlng) : { x: entry.cx, y: entry.cy };
          const dist = Math.hypot(cp.x - curCp.x, cp.y - curCp.y);
          if (dist <= entry.r && dist < bestDist) {
            best = entry;
            bestDist = dist;
          }
        }
        return best;
      },

      _onMouseMove(e) {
        this._lastMouseEvt = e;
        if (this._rafHover) return;
        this._rafHover = true;
        requestAnimationFrame(() => {
          this._rafHover = false;
          const ev = this._lastMouseEvt;
          if (!ev || !this._map) return;
          const hit = this.hitTestContainerPoint(ev.containerPoint);
          const container = this._map.getContainer();
          if (!hit) {
            if (container) container.style.cursor = '';
            this.hideTooltip();
            return;
          }
          if (container) container.style.cursor = 'pointer';
          if (this._tooltip) {
            this._tooltip.textContent = hit.type === 'cluster'
              ? (window.LootI18n?.getLang() === 'pt-br'
                ? `${hit.count} marcadores (clique para ampliar)`
                : `${hit.count} markers (click to zoom)`)
              : localizedMapMarkerName(hit.m);
            const oe = ev.originalEvent;
            if (oe && Number.isFinite(oe.clientX) && Number.isFinite(oe.clientY)) {
              this._tooltip.style.left = `${oe.clientX}px`;
              this._tooltip.style.top = `${oe.clientY}px`;
            }
            this._tooltip.classList.remove('hidden');
          }
        });
      },

      hideTooltip() {
        if (this._tooltip) {
          this._tooltip.classList.add('hidden');
        }
      },

      getStats() {
        let firstPinClientPos = null;
        if (this._map && this._visiblePinsForStats.length > 0) {
          const rect = this._map.getContainer().getBoundingClientRect();
          for (const pin of this._visiblePinsForStats) {
            const cp = this._map.latLngToContainerPoint(pin.latlng);
            const hit = this.hitTestContainerPoint(cp);
            if (hit?.type !== 'pin') continue;
            firstPinClientPos = {
              x: Math.round(rect.left + cp.x),
              y: Math.round(rect.top + cp.y),
              name: hit.m?.name || '',
              id: hit.m?.id || '',
            };
            break;
          }
        }
        return {
          ...this._stats,
          firstPinClientPos,
        };
      },
    });

    return new LayerClass();
  }

  window.__markerLayerStats = () => (state.canvasMarkerLayer ? state.canvasMarkerLayer.getStats() : null);

  function renderMarkers() {
    const filtered = getFilteredMarkers();
    const countEl = document.getElementById('marker-count');
    if (countEl) countEl.textContent = String(filtered.length);

    if (!state.useLeaflet) {
      renderCanvasMap();
      return;
    }

    // Populate sidebar legend SVG icons once
    if (window.GTA6Icons) {
      document.querySelectorAll('.legend-svg[data-icon-kind]').forEach((el) => {
        if (!el.innerHTML) {
          el.innerHTML = window.GTA6Icons.getIconSvg(el.getAttribute('data-icon-kind'));
        }
      });
    }

    if (state.canvasMarkerLayer) {
      state.canvasMarkerLayer.setMarkers(filtered);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // --- Player Marker & Breadcrumb Trail ---

  function updatePlayerOnMap(telemetry) {
    const mapPos = resolveMapPos(telemetry);
    if (!mapPos) return;

    const headingRad = Number(telemetry.heading_rad || 0);
    // RAGE GET_ENTITY_HEADING is counter-clockwise from North (+Y); CSS rotate() is clockwise
    const deg = ((-headingRad * 180) / Math.PI + 360) % 360;

    // Append to breadcrumb trail if moved meaningfully
    const prev = state.trail[state.trail.length - 1];
    if (state.trailEnabled && (!prev || Math.hypot(prev.u - mapPos.u, prev.v - mapPos.v) > 0.001)) {
      state.trail.push({ u: mapPos.u, v: mapPos.v });
      if (state.trail.length > MAX_TRAIL_POINTS) state.trail.shift();
    }

    if (!state.useLeaflet) {
      if (state.followPlayer) {
        state.cam.x = mapPos.u;
        state.cam.y = mapPos.v;
      }
      renderCanvasMap();
      return;
    }

    const L = window.L;
    const latlng = uvToLatLng(mapPos.u, mapPos.v);

    if (!state.playerMarker) {
      const icon = L.divIcon({
        className: 'player-dot-icon',
        iconSize: [16, 16],
        iconAnchor: [8, 8],
        html: '<div class="player-dot-marker"></div>'
      });
      state.playerMarker = L.marker(latlng, { icon, zIndexOffset: 1000 }).addTo(state.map);
    } else {
      state.playerMarker.setLatLng(latlng);
    }

    if (state.trailEnabled && state.trailPolyline) {
      state.trailPolyline.setLatLngs(state.trail.map((p) => uvToLatLng(p.u, p.v)));
    }

    if (state.followPlayer && state.map) {
      state.map.panTo(latlng, { animate: true, duration: 0.25 });
    }
  }

  function isOneTimeMarker(m) {
    const subKey = m.subcatKey || m.catId;
    return !PERMANENT_SUBCATS.has(subKey);
  }

  function isLegacyWeaponMark(record) {
    return record.category === 'weapons' && record.source === 'runtime_hook';
  }

  function markMapPinCollected(m, source = 'runtime_hook') {
    const pk = makeItemKey(m.category || 'landmarks', normalizeHash(m.id || m.name));
    if (state.progressMap.get(pk)?.collected || state.progressMap.get(pk)?.source === 'manual') return false;
    const rec = {
      itemKey: pk,
      category: m.category || 'landmarks',
      item_hash: normalizeHash(m.id || m.name),
      item_name: m.name,
      collected: true,
      source,
      slotId: state.slotId,
      pos: Number.isFinite(m.wx) ? { x: m.wx, y: m.wy, z: m.wz || 0 } : null,
      updatedAt: Date.now()
    };
    state.progressMap.set(pk, rec);
    window.VodkaDB.setProgressItem(rec).catch(() => {});
    if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
    renderMarkers();
    return true;
  }

  // --- 3-Point Calibration Tool ---

  function setCalibrationMode(active) {
    state.calibrating = active;
    const banner = document.getElementById('calib-banner');
    const btn = document.getElementById('btn-calibrate');
    if (banner) banner.classList.toggle('hidden', !active);
    if (btn) btn.classList.toggle('active', active);
    updateCalibrationStepHint();
  }

  function updateCalibrationStepHint() {
    const stepText = document.getElementById('calib-step-text');
    if (!stepText) return;
    const n = state.calibPoints.length;
    if (n < 3) {
      stepText.textContent = window.LootI18n
        ? window.LootI18n.t('click_calibration', 'Click point {n}/3 on the map matching your current in-game position.', { n: n + 1 })
        : `Click point ${n + 1}/3 on the map matching your current in-game position.`;
    } else {
      stepText.textContent = window.LootI18n?.t('click_calibration_done', '3 points captured! Open Details to review and save calibration.') || '3 points captured! Open Details to review and save calibration.';
    }
  }

  function renderCalibrationPins() {
    if (state.useLeaflet && state.calibLayer) {
      const L = window.L;
      state.calibLayer.clearLayers();
      state.calibPoints.forEach((pt, idx) => {
        const icon = L.divIcon({
          className: 'player-arrow-icon',
          iconSize: [22, 22],
          iconAnchor: [11, 11],
          html: `<div style="width:22px;height:22px;border-radius:50%;background:#ff2e93;border:2px solid #fff;color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 0 10px #ff2e93;">${idx + 1}</div>`
        });
        L.marker(uvToLatLng(pt.map.u, pt.map.v), { icon }).addTo(state.calibLayer);
      });
    } else {
      renderCanvasMap();
    }
  }

  function renderCalibrationModal() {
    const list = document.getElementById('calib-points-list');
    const submitBtn = document.getElementById('btn-calib-submit');
    if (!list) return;

    list.innerHTML = '';
    for (let i = 0; i < 3; i++) {
      const pt = state.calibPoints[i];
      const row = document.createElement('div');
      row.className = 'calib-point-row';
      row.innerHTML = `
        <span class="calib-point-idx">${i + 1}</span>
        <span>Game: ${pt ? `(${pt.game.x.toFixed(1)}, ${pt.game.y.toFixed(1)})` : '—'}</span>
        <span>Map: ${pt ? `(${pt.map.u.toFixed(4)}, ${pt.map.v.toFixed(4)})` : 'Click map…'}</span>
      `;
      list.appendChild(row);
    }

    if (submitBtn) {
      submitBtn.disabled = state.calibPoints.length < 3;
    }
  }

  function captureCalibrationPoint(u, v) {
    if (state.calibPoints.length >= 3) return;
    const game = state.lastTelemetry?.pos
      ? { x: Number(state.lastTelemetry.pos.x || 0), y: Number(state.lastTelemetry.pos.y || 0) }
      : { x: 0, y: 0 };

    state.calibPoints.push({ game, map: { u, v } });
    renderCalibrationPins();
    renderCalibrationModal();
    updateCalibrationStepHint();

    if (state.calibPoints.length === 3) {
      document.getElementById('calib-modal')?.classList.remove('hidden');
    }
  }

  async function submitCalibration() {
    if (state.calibPoints.length < 3) return;
    const resultEl = document.getElementById('calib-result');
    if (resultEl) resultEl.textContent = window.LootI18n?.t('submitting_calibration', 'Submitting to /api/calibration…') || 'Submitting to /api/calibration…';

    try {
      const res = await fetch('/api/calibration', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ points: state.calibPoints })
      });
      const data = await res.json();
      if (!res.ok) {
        if (resultEl) resultEl.textContent = `${window.LootI18n?.t('error_prefix', 'Error') || 'Error'}: ${data?.error || res.status}`;
        return;
      }
      applyCalibrationState(data);
      const rmse = typeof data?.rmse === 'number' ? data.rmse.toFixed(5) : 'OK';
      if (resultEl) resultEl.textContent = window.LootI18n?.t('calibration_saved', 'Calibration saved! RMSE: {rmse}', { rmse }) || `Calibration saved! RMSE: ${rmse}`;
      showToast(window.LootI18n?.t('calibration_toast', 'Calibration saved (RMSE: {rmse})', { rmse }) || `Calibration saved (RMSE: ${rmse})`);
      setCalibrationMode(false);
    } catch (err) {
      if (resultEl) resultEl.textContent = window.LootI18n?.t('network_error', 'Network error: {error}', { error: err.message }) || `Network error: ${err.message}`;
    }
  }

  function applyCalibrationState(cal) {
    if (!cal) return;
    state.calibration = cal;
    window.VodkaDB.setMeta('calibration', cal).catch(() => {});
    const statusEl = document.getElementById('calib-status');
    if (statusEl) {
      if (cal.matrix || typeof cal.rmse === 'number') {
        const rmse = typeof cal.rmse === 'number' ? cal.rmse.toFixed(4) : 'OK';
        statusEl.textContent = window.LootI18n?.t('calibrated_rmse', 'Calibrated • RMSE: {rmse}', { rmse }) || `Calibrated • RMSE: ${rmse}`;
        statusEl.classList.add('calibrated');
      } else {
        statusEl.textContent = window.LootI18n?.t('uncalibrated', 'Uncalibrated') || 'Uncalibrated';
        statusEl.classList.remove('calibrated');
      }
    }
    if (state.lastTelemetry) {
      updatePlayerOnMap(state.lastTelemetry);
    }
  }

  // --- Catalog & Thresholds Rendering ---

  function formatSubcategoryLabel(category, rawSub) {
    const s = String(rawSub || '').trim();
    const lo = s.toLowerCase();
    if (window.LootI18n?.getLang() === 'pt-br') {
      const translated = {
        'ahol street art': 'Arte urbana Ahol',
        'basketball hoops': 'Cestas de basquete',
        'cocaine flamingos': 'Flamingos de cocaína',
        'collectible cards': 'Cartas colecionáveis',
        'gold doubloons': 'Dobrões de ouro',
        'book swaps': 'Trocas de livros',
        'luxury watches': 'Relógios de luxo',
        'style magazines': 'Revistas de estilo',
        magazines: 'Revistas',
        "wyman's cars": 'Carros do Wyman',
        'unique weapons': 'Armas únicas',
        'weapon pickups': 'Armas coletáveis',
        'standout vehicles': 'Veículos especiais',
        'side missions': 'Missões secundárias',
        'illegal operations': 'Operações ilegais',
        'random events': 'Eventos aleatórios',
        'safehouses': 'Casas seguras',
        'garages': 'Garagens',
        'fishing spots': 'Pontos de pesca',
        'basketball hoop': 'Cesta de basquete',
        'ahol street art #': 'Arte urbana Ahol #'
      };
      if (translated[lo]) return translated[lo];
      if (lo.startsWith('ahol street art #')) return `Arte urbana Ahol #${s.slice('Ahol Street Art #'.length)}`;
    }
    if (category === 'collectibles') {
      const map = {
        'ahol street art': 'Ahol Street Art',
        'basketball hoops': 'Basketball Hoops',
        'cocaine flamingos': 'Cocaine Flamingos',
        'collectible cards': 'Collectible Cards',
        'gold doubloons': 'Gold Doubloons',
        'library book swaps': 'Book Swaps',
        'luxury watches': 'Luxury Watches',
        'magazine styles': 'Style Magazines',
        magazines: 'Magazines',
        "wyman's cars": "Wyman's Cars"
      };
      return map[lo] || s.replace(/\b\w/g, (c) => c.toUpperCase());
    }
    if (category === 'robberies') {
      const [typeRaw, flagRaw] = lo.split('•').map((x) => x.trim());
      const typeMap = {
        shorefront: 'ShoreFront Bank',
        fleeca: 'Fleeca Bank',
        lombank: 'Lombank',
        druthers: 'Druthers Bank',
        payday: 'Payday Loan',
        jewelry: "Smash 'n' Grab",
        convenience: 'Convenience Store',
        liquor: 'Liquor Store',
        fastfood: 'Fast Food',
        deli: 'Deli & Cafe',
        pawn: 'Pawn Shop'
      };
      const base = typeMap[typeRaw] || s.replace(/\b\w/g, (c) => c.toUpperCase());
      return flagRaw ? `${base} (${flagRaw.replace(/\b\w/g, (c) => c.toUpperCase())})` : base;
    }
    if (category === 'gang_operations') {
      return s
        .split('•')
        .map((part) => part.trim().replace(/\b\w/g, (c) => c.toUpperCase()))
        .filter(Boolean)
        .join(' • ');
    }
    return s;
  }

  function translateMapCategory(key, fallback) {
    const raw = String(fallback || key || '');
    const lang = window.LootI18n?.getLang();
    if (lang !== 'pt-br') return raw;
    const normalizedKey = String(key || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const translated = window.LootI18n?.t(`mapcat_${normalizedKey}`, raw);
    if (translated && translated !== `mapcat_${normalizedKey}`) return translated;
    if (/\bcards$/i.test(raw)) return `${raw.replace(/\s+cards$/i, '')} • cartas`;
    if (/^standout\s*•/i.test(raw)) return raw.replace(/^standout\s*•/i, 'Especial •');
    return raw;
  }

  function translateMapSection(raw) {
    const title = String(raw || '');
    const normalized = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const aliases = { properties: 'important', collectible_cards: 'cards', food_drink: 'food' };
    const key = aliases[normalized] || normalized;
    const translated = window.LootI18n?.t(`mapsection_${key}`, title) || title;
    if (window.LootI18n?.getLang() === 'pt-br' && translated === title) {
      return ({ 'standout vehicles': 'VEÍCULOS ESPECIAIS', 'local places': 'LOCAIS' })[title.toLowerCase()] || title;
    }
    return translated;
  }

  function localizedItemName(rawName, category, sub) {
    const raw = String(rawName || '');
    if (window.LootI18n?.getLang() !== 'pt-br') return raw;
    if (raw.trim().toLowerCase() === 'scoop container') return 'Contêiner SCOOP';
    if (/^collectible\s+0x[0-9a-f]+$/i.test(raw)) return raw.replace(/^collectible/i, 'Colecionável');
    if (/^standout\s*[•-]/i.test(raw)) return raw.replace(/^standout\s*[•-]/i, 'Especial • ');
    return humanizeItemName(raw, category, sub);
  }

  function localizedMarkerDescription(rawDescription, subcategory) {
    const raw = String(rawDescription || '');
    if (window.LootI18n?.getLang() !== 'pt-br') return raw;
    if (String(subcategory || '').toLowerCase() === 'scoops' && raw.trim().toLowerCase() === 'requires the cut-off tool.') {
      return window.LootI18n?.t('requires_cut_off_tool', 'Requer a ferramenta de corte.') || 'Requer a ferramenta de corte.';
    }
    return raw;
  }

  function localizedMapMarkerName(marker) {
    const raw = String(marker?.name || 'Marker');
    if (window.LootI18n?.getLang() !== 'pt-br') return raw;

    let name = localizedItemName(raw, marker?.category, marker?.sub || marker?.catName);
    const phraseTranslations = [
      [/\bBayside Apartments\b/gi, 'Apartamentos Bayside'],
      [/\bShorefront Bank\b/gi, 'Banco Shorefront'],
      [/\bFleeca Bank\b/gi, 'Banco Fleeca'],
      [/\bLombank\b/gi, 'Lombank'],
      [/\bAhol Street Art\b/gi, 'Arte urbana Ahol'],
      [/\bParking Garages?\b/gi, 'Estacionamento'],
      [/\bApartments\b/gi, 'Apartamentos'],
      [/\bApartment\b/gi, 'Apartamento'],
      [/\bSafehouses?\b/gi, 'Casa segura'],
      [/\bGarages?\b/gi, 'Garagem'],
      [/\bATMs?\b/gi, 'Caixa eletrônico'],
      [/\bBanks?\b/gi, 'Banco'],
      [/\bHospitals?\b/gi, 'Hospital'],
      [/\bMarinas?\b/gi, 'Marina'],
      [/\bAirports?\b/gi, 'Aeroporto'],
      [/\bHelipads?\b/gi, 'Heliponto'],
      [/\bGas Stations?\b/gi, 'Posto de gasolina'],
      [/\bCar Washes?\b/gi, 'Lava-rápido'],
      [/\bBus Stops?\b/gi, 'Ponto de ônibus'],
      [/\bTrain Stations?\b/gi, 'Estação de trem'],
      [/\bFerry Terminals?\b/gi, 'Terminal de balsa'],
      [/\bCinemas?\b/gi, 'Cinema'],
      [/\bGyms?\b/gi, 'Academia'],
      [/\bNightclubs?\b/gi, 'Casa noturna'],
      [/\bVehicle Spawns?\b/gi, 'Local de veículo'],
      [/\bCar Dealerships?\b/gi, 'Concessionária'],
      [/\bWeapon Pickups?\b/gi, 'Arma coletável'],
      [/\bBody Armor\b/gi, 'Colete à prova de balas'],
      [/\bFast Food\b/gi, 'Comida rápida'],
      [/\bStreet Food\b/gi, 'Comida de rua'],
      [/\bSide Missions?\b/gi, 'Missão secundária'],
      [/\bRandom Events?\b/gi, 'Evento aleatório'],
      [/\bFishing Spots?\b/gi, 'Ponto de pesca'],
      [/\bShooting Ranges?\b/gi, 'Estande de tiro'],
      [/\bPayday Loans?\b/gi, 'Empréstimo consignado'],
      [/\bConvenience Stores?\b/gi, 'Loja de conveniência'],
      [/\bFire Stations?\b/gi, 'Corpo de bombeiros'],
      [/\bPolice Stations?\b/gi, 'Delegacia'],
      [/\bCar Meets?\b/gi, 'Encontro de carros'],
      [/\bStunt Jumps?\b/gi, 'Salto acrobático'],
      [/\bStreet Art\b/gi, 'Arte urbana'],
      [/\bGold Doubloons?\b/gi, 'Dobrão de ouro'],
      [/\bCollectible Cards?\b/gi, 'Carta colecionável'],
      [/\bLuxury Watches?\b/gi, 'Relógio de luxo'],
      [/\bStyle Magazines?\b/gi, 'Revista de estilo'],
      [/\bBook Swaps?\b/gi, 'Troca de livro'],
      [/\bCocaine Flamingos?\b/gi, 'Flamingo de cocaína'],
      [/\bBasketball Hoops?\b/gi, 'Cesta de basquete'],
      [/\bMurals?\b/gi, 'Mural'],
      [/\bMeteorites?\b/gi, 'Meteorito'],
      [/\bHidden Packages?\b/gi, 'Pacote escondido'],
      [/\bTreasures?\b/gi, 'Tesouro'],
      [/\bStashes?\b/gi, 'Esconderijo'],
      [/\bUnder the Bridge\b/gi, 'Sob a ponte'],
      [/\bUnique Weapons?\b/gi, 'Arma única'],
      [/\bWeapons?\b/gi, 'Arma'],
      [/\bSafe\b/gi, 'Cofre']
    ];
    for (const [pattern, translation] of phraseTranslations) name = name.replace(pattern, translation);
    return name;
  }

  function humanizeItemName(rawName, category, sub, fallbackIdx = 1) {
    const raw = String(rawName || '').trim();
    const cleanSub = formatSubcategoryLabel(category, sub);
    if (window.LootI18n?.getLang() === 'pt-br') {
      const translatedPrefixes = [
        ['Ahol Street Art #', 'Arte urbana Ahol #'],
        ['Basketball Hoop #', 'Cesta de basquete #'],
        ['Gold Doubloon #', 'Dobrão de ouro #'],
        ['Collectible Card #', 'Carta colecionável #'],
        ['Luxury Watch #', 'Relógio de luxo #'],
        ['Style Magazine #', 'Revista de estilo #'],
        ['Book Swap #', 'Troca de livro #'],
        ['Cocaine Flamingo #', 'Flamingo de cocaína #']
      ];
      for (const [from, to] of translatedPrefixes) {
        if (raw.toLowerCase().startsWith(from.toLowerCase())) return to + raw.slice(from.length);
      }
    }
    if (!raw) return `${cleanSub} #${fallbackIdx}`;

    // Already clean human-readable name (has spaces and no underscores)
    if (/\s/.test(raw) && !/_/.test(raw)) return raw;

    // Pure hex hashes (like collectible cards "00f01fa2") -> friendly numbered label until linked to card marker
    if (/^(0x)?[0-9a-f]{7,16}$/i.test(raw)) {
      const singular = cleanSub.replace(/s$/, '');
      return `${singular} #${fallbackIdx}`;
    }

    if (category === 'collectibles') {
      const lo = raw.toLowerCase();

      // Luxury watches: watchcrowex006 -> Crowex Watch #6, watchblancgiroux001 -> Blanc & Giroux Watch #1
      const watchMatch = lo.match(/^watch([a-z]+?)(\d+)([a-z]?)$/);
      if (watchMatch) {
        const brandMap = {
          crowex: 'Crowex',
          blancgiroux: 'Blanc & Giroux',
          vangelico: 'Vangelico',
          pendulus: 'Pendulus',
          covgari: 'Covgari',
          kronos: 'Kronos',
          endurance: 'Endurance'
        };
        const brand = brandMap[watchMatch[1]] || watchMatch[1].replace(/\b\w/g, (c) => c.toUpperCase());
        const num = parseInt(watchMatch[2], 10);
        const suf = watchMatch[3] ? watchMatch[3].toUpperCase() : '';
        return `${brand} Watch #${num}${suf}`;
      }

      // Style magazines: uniquelookhairstylefemale001 -> Female Hairstyle #1
      const styleMatch = lo.match(/^uniquelook([a-z]+?)(female|male)(\d+)$/);
      if (styleMatch) {
        const gender = styleMatch[2] === 'female' ? 'Female' : 'Male';
        const kind = styleMatch[1].replace(/hairstyle/, 'Hairstyle').replace(/beard/, 'Beard').replace(/makeup/, 'Makeup').replace(/outfit/, 'Outfit').replace(/tattoo/, 'Tattoo');
        return `${gender} ${kind.replace(/\b\w/g, (c) => c.toUpperCase())} #${parseInt(styleMatch[3], 10)}`;
      }

      // Magazines: collectiblemagazinecars -> Cars Magazine
      const magMatch = lo.match(/^collectiblemagazine([a-z0-9]+)$/);
      if (magMatch) {
        return `${magMatch[1].replace(/\b\w/g, (c) => c.toUpperCase())} Magazine`;
      }

      // Wyman's cars: wymandeviantvehicle -> Wyman's Deviant
      const wymanMatch = lo.match(/^wyman([a-z0-9]+?)vehicle$/);
      if (wymanMatch) {
        const car = wymanMatch[1].replace(/kitcar/, 'Kit Car').replace(/\b\w/g, (c) => c.toUpperCase());
        return `Wyman's ${car}`;
      }

      // Numbered collectibles including trailing letter suffix (e.g. pinkflamingoslocation001a -> Cocaine Flamingo #1A)
      const numMatch = raw.match(/(\d+)([a-z]?)\s*$/i);
      if (numMatch) {
        const num = parseInt(numMatch[1], 10);
        const suffix = numMatch[2] ? numMatch[2].toUpperCase() : '';
        const singularMap = {
          'Ahol Street Art': 'Ahol Street Art',
          'Basketball Hoops': 'Basketball Hoop',
          'Cocaine Flamingos': 'Cocaine Flamingo',
          'Gold Doubloons': 'Gold Doubloon',
          'Book Swaps': 'Book Swap',
          'Luxury Watches': 'Luxury Watch',
          'Style Magazines': 'Style Magazine',
          'Collectible Cards': 'Collectible Card'
        };
        const base = singularMap[cleanSub] || cleanSub.replace(/s$/, '');
        return `${base} #${num}${suffix}`;
      }
    }

    if (category === 'vehicles') {
      return raw
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z])(\d)/gi, '$1 $2')
        .replace(/(\d)([a-z])/gi, '$1 $2')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
    }

    return raw
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function getCatalogIconKind(item) {
    const sub = String(item.sub || '').toLowerCase();
    if (item.category === 'weapons') return item.isStandardWeapon ? 'weapon' : 'unique_weapon';
    if (item.category === 'vehicles') return 'standout_car';
    if (item.category === 'gang_operations') return 'gang_operation';
    if (item.category === 'challenges') return 'stunt_jump';
    if (item.category === 'trophies') return 'kenton';
    if (item.category === 'animals') return 'hunting';
    if (item.category === 'side_missions') return 'side_mission';
    if (item.category === 'robberies') return sub.includes('bank') ? 'bank' : 'robbery';
    if (sub.includes('flamingo')) return 'flamingo';
    if (sub.includes('street art')) return 'street_art';
    if (sub.includes('meteor')) return 'meteorite';
    if (sub.includes('watch')) return 'watch';
    if (sub.includes('card')) return 'card';
    if (sub.includes('book')) return 'book_swap';
    if (sub.includes('mag')) return 'magazine';
    if (sub.includes('mural')) return 'mural';
    if (sub.includes('scoop')) return 'scoop';
    if (sub.includes('kenton')) return 'kenton';
    if (sub.includes('underwater')) return 'underwater';
    return 'loot_box';
  }

  function normalizeCatalogResponse(raw) {
    if (!raw || typeof raw !== 'object') return;

    const subCounters = new Map();
    const nextIdx = (k) => {
      const v = (subCounters.get(k) || 0) + 1;
      subCounters.set(k, v);
      return v;
    };

    const mapCollectible = (r) => {
      const sub = r.cardSet ? `Card: ${r.cardSet}` : formatSubcategoryLabel('collectibles', r.category || 'Collectible');
      const rawName = r.name || r.label || r.key_hash || '';
      const hasCardSet = Boolean(r.cardSet);
      return {
        category: 'collectibles',
        hash: normalizeHash(r.key_hash || r.hash || r.id || r.name),
        rawName,
        name: hasCardSet ? rawName : humanizeItemName(rawName, 'collectibles', sub, nextIdx(sub)),
        sub,
        cardSet: r.cardSet || '',
        placeId: r.placeId || '',
        markerSubcat: hasCardSet ? `cardset:${r.cardSet}` : '',
        ...(Number.isFinite(r.wx) && Number.isFinite(r.wy) ? { wx: r.wx, wy: r.wy } : {}),
        countsFor100: true
      };
    };

    const mapVehicle = (r) => {
      const cls = r.page || 'Other';
      const sub = `Base • ${cls}`;
      const rawName = r.display_name || r.game_name || r.model || r.name || '';
      return {
        category: 'vehicles',
        hash: normalizeHash(r.compendium_key || r.hash || r.model),
        rawName: r.model || rawName,
        name: humanizeItemName(rawName, 'vehicles', cls, nextIdx(sub)),
        sub,
        isBaseVehicle: true,
        countsFor100: true
      };
    };

    const mapGangOp = (r) => {
      const rawSub = [r.gang, r.kind].filter(Boolean).join(' • ') || 'Gang Operation';
      const sub = formatSubcategoryLabel('gang_operations', rawSub);
      const rawName = r.map_name || r.owner || '';
      return {
        category: 'gang_operations',
        hash: normalizeHash(r.owner_hash || r.hash || r.owner),
        rawName,
        name: humanizeItemName(rawName, 'gang_operations', sub, nextIdx(sub)),
        sub,
        countsFor100: String(r.counts_for_100 ?? 'yes').toLowerCase() !== 'no'
      };
    };

    const mapRobbery = (r) => {
      const rawSub = [r.type, r.flags].filter(Boolean).join(' • ') || 'Robbery';
      const sub = formatSubcategoryLabel('robberies', rawSub);
      const rawName = r.label || r.name || r.id || '';
      return {
        category: 'robberies',
        hash: normalizeHash(r.id || r.hash || r.name),
        rawName,
        name: humanizeItemName(rawName, 'robberies', sub, nextIdx(sub)),
        sub,
        countsFor100: true
      };
    };

    const coll = raw.collectibles || [];
    const veh = raw.vehicles || raw.vehicle_compendium || [];
    const gang = raw.gang_operations || raw.gangOperations || [];
    const rob = raw.robberies || raw.robbery_locations || [];

    state.catalog.collectibles = Array.isArray(coll) ? coll.map(mapCollectible) : [];
    state.catalog.vehicles = Array.isArray(veh) ? veh.map(mapVehicle) : [];
    state.catalog.gang_operations = Array.isArray(gang) ? gang.map(mapGangOp) : [];
    state.catalog.robberies = Array.isArray(rob) ? rob.map(mapRobbery) : [];
  }

  function isItemCollected(category, hash) {
    const rec = state.progressMap.get(makeItemKey(category, hash));
    return Boolean(rec && rec.collected);
  }

  function itemDone(item) {
    const record = state.progressMap.get(makeItemKey(item.category, item.hash));
    if (record?.source === 'manual') return record.collected;
    return Boolean(item.autoDone || record?.collected);
  }

  function isTrophyAutoUnlocked(trophy) {
    const b = trophy && trophy.back;
    if (!Array.isArray(b) || !b.length) return false;
    const lc = (state.liveChecklist && state.liveChecklist.counts) || {};
    const lines =
      state.liveChecklist && state.liveChecklist.checklist && Array.isArray(state.liveChecklist.checklist.lines)
        ? state.liveChecklist.checklist.lines
        : [];
    const lineMap = new Map();
    for (const ln of lines) {
      if (ln && ln.key) lineMap.set(ln.key, ln);
    }
    if (b[0] === 'visited_regions') {
      const visited = (state.exploredRegions && Number(state.exploredRegions.visitedCount)) || 0;
      const total = (state.exploredRegions && Number(state.exploredRegions.totalNamed)) || 52;
      return visited >= total;
    }
    if (b[0] === 'line' && b[1]) {
      const k = String(b[1]);
      const ln = lineMap.get(k);
      const target = Number(b[2] ?? ln?.of ?? Infinity);
      const field = b[3] === 'dollars' ? 'value' : (b[3] || 'count');
      if (ln && Number(ln[field] || 0) >= target) return true;
      if (field === 'count' && Number(lc[k] || 0) >= target) return true;
      return false;
    }
    const key = String(b[0]);
    const target = Number(b[1] || 1);
    if (Number(lc[key] || 0) >= target) return true;
    const ln = lineMap.get(key);
    if (ln && Number(ln.count || 0) >= target) return true;
    const th = state.thresholds.find((t) => String(t.category || '').toLowerCase().includes(key.toLowerCase()));
    if (th && computeThresholdCurrent(th) >= target) return true;
    return false;
  }

  function getExtendedTabItems(tabKey) {
    const ed = state.extendedData || {};
    const ep = state.extendedProgress || {};
    const lc = (state.liveChecklist && state.liveChecklist.counts) || {};

    if (tabKey === 'collectibles') {
      const known = state.catalog.collectibles || [];
      const keys = new Set(known.map(row => row.hash));
      const extra = new Set(ep.unnamedCollectibles || state.backupKeys || []);
      for (const row of state.progressMap.values()) {
        if (row.category === 'collectibles' && ['backup', 'manual'].includes(row.source) &&
            /^[0-9a-f]{8}$/.test(row.item_hash)) extra.add(row.item_hash);
      }
      return known.concat([...extra].filter(hash => !keys.has(hash)).map(hash => ({
        category:'collectibles', hash, name:'Collectible 0x' + hash,
        sub:window.LootI18n?.t('unidentified_collectible', 'Colecionável não identificado') || 'Colecionável não identificado', countsFor100:false
      })));
    }

    if (tabKey === 'challenges') {
      const chData = ed.challenges || {};
      const cats = Array.isArray(chData.categories) ? chData.categories : [];
      const known = Array.isArray(chData.known) ? chData.known : [];
      const epCats = ep.challenges && Array.isArray(ep.challenges.categories) ? ep.challenges.categories : [];
      const saveCatByKey = new Map();
      const doneKnownSet = new Set();
      for (const sc of epCats) {
        if (!sc) continue;
        saveCatByKey.set(sc.key, sc);
        for (const ch of sc.challenges || []) {
          if (ch && (ch.completed || ch.done) && ch.id) {
            doneKnownSet.add(normalizeHash(ch.id));
          }
        }
      }
      const rows = [];
      for (const c of cats) {
        const sc = saveCatByKey.get(c.key);
        const liveVal = Number(lc[`ch_${c.key}`] || 0);
        const saveVal = sc ? Number(sc.done || 0) : 0;
        const savedCount = state.progressMap.get(makeItemKey('challenges', c.id || c.key))?.count || 0;
        const done = Math.max(liveVal, saveVal, savedCount);
        const of = Number(c.of || 10);
        rows.push({
          category: 'challenges',
          hash: normalizeHash(c.id || c.key),
          name: c.label,
          sub: 'Challenge Categories',
          isChallengeCategory: true,
          done,
          of,
          autoDone: done >= of,
          desc: `Progress: ${done} / ${of} challenges completed`
        });
      }
      for (const kc of known) {
        const h = normalizeHash(kc.id);
        rows.push({
          category: 'challenges',
          hash: h,
          name: kc.title,
          sub: 'Known Objectives',
          desc: kc.description || '',
          autoDone: doneKnownSet.has(h)
        });
      }
      return rows;
    }

    if (tabKey === 'trophies') {
      const trophies = Array.isArray(ed.trophies) ? ed.trophies : [];
      const baseUnlocked = new Map();
      let unlockedNonPlat = 0;
      for (const t of trophies) {
        const h = normalizeHash(t.id);
        const isPlat = String(t.grade || '').toLowerCase() === 'platinum';
        const auto = !isPlat && isTrophyAutoUnlocked(t);
        baseUnlocked.set(h, auto);
        if (!isPlat && itemDone({category:'trophies', hash:h, autoDone:auto})) unlockedNonPlat += 1;
      }
      const nonPlatTotal = Math.max(1, trophies.length - 1);
      return trophies.map((t) => {
        const h = normalizeHash(t.id);
        const grade = String(t.grade || 'bronze').toLowerCase();
        const autoDone = grade === 'platinum' ? unlockedNonPlat >= nonPlatTotal : Boolean(baseUnlocked.get(h));
        return {
          category: 'trophies',
          hash: h,
          name: t.name,
          sub: grade.toUpperCase(),
          grade,
          desc: t.reason || t.req || '',
          autoDone
        };
      });
    }

    if (tabKey === 'animals') {
      const animals = Array.isArray(ed.animals) ? ed.animals : [];
      const discoveredSet = new Set((Array.isArray(ep.animals) ? ep.animals : []).map((id) => normalizeHash(id)));
      const huntingPins = state.markers.filter((m) => (m.subcatKey || m.catId) === 'hunting' && Number.isFinite(m.wx) && Number.isFinite(m.wy));
      return animals.map((a) => {
        const h = normalizeHash(a.id);
        const sub =
          a.grade === 'unique'
            ? 'Unique Animals'
            : a.grade === 'rare'
              ? 'Rare Animals'
              : 'Named Wildlife';
        const nmLower = String(a.label || a.name || '').toLowerCase();
        const pin = nmLower && huntingPins.find(p => String(p.name || '').trim().toLowerCase() === nmLower);
        return {
          category: 'animals',
          hash: h,
          name: a.label || a.name || h,
          sub,
          autoDone: discoveredSet.has(h),
          markerRef: pin || undefined,
          markerSubcat: 'hunting',
          wx: pin ? pin.wx : undefined,
          wy: pin ? pin.wy : undefined,
          wz: pin && Number.isFinite(pin.wz) ? pin.wz : undefined
        };
      });
    }

    if (tabKey === 'side_missions') {
      const missions = Array.isArray(ed.sideMissions) ? ed.sideMissions : [];
      const doneSet = new Set(
        (Array.isArray(ep.sideMissions) ? ep.sideMissions : [])
          .filter((sm) => sm && sm.state === 'done')
          .map((sm) => normalizeHash(sm.id))
      );
      const smPins = state.markers.filter((m) => (m.subcatKey || m.catId) === 'side-missions' && Number.isFinite(m.wx) && Number.isFinite(m.wy));
      return missions.map((sm) => {
        const h = normalizeHash(sm.id);
        const tl = String(sm.title || '').toLowerCase();
        const pin = smPins.find((p) => {
          const pn = String(p.name || '').toLowerCase();
          return pn === tl || pn.includes(tl) || tl.includes(pn);
        });
        return {
          category: 'side_missions',
          hash: h,
          name: sm.title,
          sub: sm.chapter != null ? `Chapter ${sm.chapter}` : sm.kind === 'objective' ? 'Objective' : 'Side Mission',
          autoDone: doneSet.has(h),
          markerRef: pin || undefined,
          markerSubcat: 'side-missions',
          wx: pin ? pin.wx : undefined,
          wy: pin ? pin.wy : undefined,
          wz: pin && Number.isFinite(pin.wz) ? pin.wz : undefined
        };
      });
    }

    return null;
  }

  function countCollectedInTab(tabKey) {
    if (tabKey === 'challenges') {
      const extItems = getExtendedTabItems('challenges') || [];
      const catDone = extItems.filter((it) => it.isChallengeCategory).reduce((acc, it) => acc + (it.done || 0), 0);
      const epTotal = Math.max(state.extendedProgress?.challenges?.done || 0,
        state.progressMap.get('challenges:total')?.count || 0);
      const liveCh = (state.liveChecklist?.counts && Number(state.liveChecklist.counts.challenges)) || 0;
      const manualKnown = extItems.filter((it) => !it.isChallengeCategory && itemDone(it)).length;
      const total = Number(state.extendedData?.challenges?.of || 80);
      return { done: Math.min(total, Math.max(catDone, epTotal, liveCh, manualKnown)), total };
    }
    if (tabKey === 'trophies' || tabKey === 'animals' || tabKey === 'side_missions') {
      const extItems = getExtendedTabItems(tabKey) || [];
      let done = 0;
      for (const it of extItems) {
        if (itemDone(it)) done += 1;
      }
      return { done, total: extItems.length };
    }
    const items = getExtendedTabItems(tabKey) || state.catalog[tabKey] || [];
    let done = 0;
    for (const it of items) {
      if (isItemCollected(tabKey, it.hash)) done += 1;
    }
    return { done, total: items.length };
  }

  function countFoundPinsBySubcats(subcatKeys) {
    const allowed = new Set(subcatKeys);
    let n = 0;
    for (const m of state.markers) {
      if (allowed.has(m.subcatKey || m.catId) && isMarkerFound(m)) n += 1;
    }
    return n;
  }

  function countCompletedCardSets() {
    const sets = new Map();
    for (const m of state.markers) {
      const sk = m.subcatKey || '';
      if (!sk.startsWith('cardset:')) continue;
      let st = sets.get(sk);
      if (!st) {
        st = { total: 0, done: 0 };
        sets.set(sk, st);
      }
      st.total += 1;
      if (isMarkerFound(m)) st.done += 1;
    }
    let completed = 0;
    for (const st of sets.values()) {
      if (st.total > 0 && st.done >= st.total) completed += 1;
    }
    return completed;
  }

  function computeThresholdCurrent(threshold) {
    const tKey = String(threshold.key || '').toLowerCase();
    const name = String(threshold.category || '').toLowerCase();
    const lc = (state.liveChecklist && state.liveChecklist.counts) || {};
    const live = (k) => (typeof lc[k] === 'number' && Number.isFinite(lc[k]) ? lc[k] : 0);

    if (tKey === 'narcotics' || tKey === 'jewelry' || tKey === 'markedbills' || tKey === 'vehiclesfenced') {
      return live(tKey);
    }
    if (tKey === 'story' || (!tKey && name.includes('story'))) {
      return live('story');
    }
    if (tKey === 'optionaltasks' || name.includes('optional task') || name.includes('side mission')) {
      return Math.max(live('optionaltasks'), countFoundPinsBySubcats(['side-missions']));
    }
    if (tKey === 'gangs' || name.includes('gang operation')) {
      return Math.max(live('gangs'), countCollectedInTab('gang_operations').done, countFoundPinsBySubcats(['operations']));
    }
    if (tKey === 'vehicles' || (!tKey && name.includes('vehicle'))) {
      const baseDone = state.catalog.vehicles.filter((v) => v.isBaseVehicle && isItemCollected('vehicles', v.hash)).length;
      return Math.max(live('vehicles'), baseDone);
    }
    if (tKey === 'weapons' || (!tKey && name.includes('weapon'))) {
      const stdDone = state.catalog.weapons.filter((w) => w.isStandardWeapon && isItemCollected('weapons', w.hash)).length;
      return Math.max(live('weapons'), stdDone);
    }
    if (tKey === 'animals' || name.includes('animal')) {
      return Math.max(live('animals'), countCollectedInTab('animals').done);
    }
    if (tKey === 'vaults' || name.includes('vault')) {
      return live('vaults');
    }
    if (tKey === 'bankjobs' || name.includes('bank')) {
      const cat = state.catalog.robberies.filter(
        (r) => /fleeca|lombank|shorefront|bank/i.test(r.sub) && isItemCollected('robberies', r.hash)
      ).length;
      return Math.max(live('bankjobs'), cat, countFoundPinsBySubcats(['banks', 'big-banks']));
    }
    if (tKey === 'paydayloans' || name.includes('payday')) {
      const cat = state.catalog.robberies.filter(
        (r) => /payday/i.test(r.sub) && isItemCollected('robberies', r.hash)
      ).length;
      return Math.max(live('paydayloans'), cat, countFoundPinsBySubcats(['payday-loans']));
    }
    if (tKey === 'stickups' || name.includes('convenience') || name.includes('stick up')) {
      const cat = state.catalog.robberies.filter(
        (r) => /convenience|liquor|fast food|deli/i.test(r.sub) && isItemCollected('robberies', r.hash)
      ).length;
      return Math.max(live('stickups'), cat, countFoundPinsBySubcats(['convenience', 'liquor', 'fast-food']));
    }
    if (tKey === 'smashngrabs' || name.includes('smash')) {
      const cat = state.catalog.robberies.filter(
        (r) => /jewelry|pawn/i.test(r.sub) && isItemCollected('robberies', r.hash)
      ).length;
      return Math.max(live('smashngrabs'), cat, countFoundPinsBySubcats(['jewelry', 'pawn-shops']));
    }
    if (tKey === 'flamingos' || name.includes('flamingo')) {
      const cat = state.catalog.collectibles.filter(
        (c) => /flamingo/i.test(c.sub) && isItemCollected('collectibles', c.hash)
      ).length;
      return Math.max(live('cat_flamingos'), cat, countFoundPinsBySubcats(['flamingos']));
    }
    if (tKey === 'playlists' || name.includes('playlist')) {
      // A playlist may have multiple promotional posters. Only count completions.
      return state.progressMap.get('checklist:playlists')?.count ?? live('playlists');
    }
    if (tKey === 'kenton' || name.includes('kenton')) {
      return Math.max(live('kenton'), countFoundPinsBySubcats(['kenton']));
    }
    if (tKey === 'cardsets' || name.includes('card')) {
      // Threshold asks for 15 completed card sets (18 sets total), not individual cards!
      return Math.max(live('cardsets'), countCompletedCardSets());
    }
    if (tKey === 'waink' || name.includes('waink')) {
      return Math.max(live('cat_landmarks'), live('waink'), countFoundPinsBySubcats(['landmarks', 'sculptures', 'curiosities', 'billboards', 'no-flusher']));
    }
    if (tKey === 'stunts' || name.includes('stunt')) {
      const catStunts = live('cat_stunt-jumps') + live('cat_under-bridges') + live('cat_knife-flights') + live('cat_base-jumps');
      return Math.max(live('stunts'), catStunts, countFoundPinsBySubcats(['stunt-jumps', 'base-jumps', 'knife-flights', 'under-bridges']));
    }
    if (tKey === 'hoops' || name.includes('hoop')) {
      const cat = state.catalog.collectibles.filter(
        (c) => /hoop/i.test(c.sub) && isItemCollected('collectibles', c.hash)
      ).length;
      return Math.max(live('hoops'), cat, countFoundPinsBySubcats(['hoops']));
    }
    if (tKey === 'drones' || name.includes('drone')) {
      return Math.max(live('drones'), countFoundPinsBySubcats(['drone-races']));
    }
    if (tKey === 'racechallenges' || name.includes('race challenge')) {
      return live('racechallenges');
    }
    if (tKey === 'races' || name.includes('race')) {
      return Math.max(live('races'), countFoundPinsBySubcats(['races']));
    }
    if (tKey === 'shootingranges' || name.includes('shooting')) {
      return Math.max(live('shootingranges'), countFoundPinsBySubcats(['shooting-ranges']));
    }
    if (tKey === 'videogames' || name.includes('video game') || name.includes('arcade')) {
      return Math.max(live('videogames'), countFoundPinsBySubcats(['arcade']));
    }
    if (tKey === 'pool' || name.includes('pool')) {
      return Math.max(live('pool'), countFoundPinsBySubcats(['pool']));
    }
    if (tKey === 'minigolf' || name.includes('golf')) {
      return Math.max(live('minigolf'), countFoundPinsBySubcats(['golf']));
    }
    if (tKey === 'challenges' || name.includes('challenge')) {
      return Math.max(live('challenges'), countCollectedInTab('challenges').done);
    }
    if (tKey === 'bret' || name.includes('bret')) {
      return live('bret');
    }
    if (tKey === 'underwater' || name.includes('underwater')) {
      const cat = state.catalog.collectibles.filter(
        (c) => /underwater|treasure|dive/i.test(c.sub) && isItemCollected('collectibles', c.hash)
      ).length;
      return Math.max(live('underwater'), live('cat_underwater'), cat, countFoundPinsBySubcats(['underwater']));
    }
    if (tKey === 'styles' || name.includes('style')) {
      return Math.max(live('styles'), countFoundPinsBySubcats(['style-magazines']));
    }
    if (tKey === 'magazines' || name.includes('magazine') || name.includes('book') || name.includes('comic')) {
      const cat = state.catalog.collectibles.filter(
        (c) => /magazine|book|comic/i.test(c.sub) && isItemCollected('collectibles', c.hash)
      ).length;
      return Math.max(live('magazines'), cat, countFoundPinsBySubcats(['reading', 'book-swaps', 'style-magazines']));
    }
    if (tKey === 'meditation' || name.includes('meditation')) {
      const cat = state.catalog.collectibles.filter(
        (c) => /meditation/i.test(c.sub) && isItemCollected('collectibles', c.hash)
      ).length;
      return Math.max(live('meditation'), cat, countFoundPinsBySubcats(['meditations']));
    }
    return 0;
  }

  function formatThresholdValue(val, unit) {
    const n = Math.round(Number(val || 0));
    if (unit === 'dollars') {
      return n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${n}`;
    }
    if (unit === 'percent') {
      return `${n}%`;
    }
    return String(n);
  }

  function renderThresholdsAndOverall() {
    const list = document.getElementById('thresholds-list');
    if (!list) return;

    if (!state.thresholds.length) {
      list.innerHTML = `<div class="empty-hint">${window.LootI18n?.t('status_no_thresholds', 'No thresholds loaded.') || 'No thresholds loaded.'}</div>`;
      return;
    }

    list.innerHTML = '';
    let weightedSum = 0;
    let weightTotal = 0;

    for (const t of state.thresholds) {
      const req = Math.max(1, Number(t.required_for_100 || 1));
      const cur = computeThresholdCurrent(t);
      const ratio = Math.min(1, cur / req);
      const w = Number(t.weight) > 0 ? Number(t.weight) : 1;
      weightedSum += ratio * w;
      weightTotal += w;

      const curTxt = formatThresholdValue(cur, t.unit);
      const reqTxt = formatThresholdValue(req, t.unit);

      const item = document.createElement('div');
      item.className = 'threshold-item';
      item.innerHTML = `
        <div class="threshold-top">
          <span class="threshold-name" title="${escapeHtml(t.category)}">${escapeHtml(t.category)}</span>
          <span class="threshold-nums ${ratio >= 1 ? 'done' : ''}">${curTxt}/${reqTxt}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width: ${(ratio * 100).toFixed(1)}%"></div>
        </div>
      `;
      if (t.key === 'playlists') {
        const counter = document.createElement('select');
        counter.id = 'playlist-count';
        counter.setAttribute('aria-label', t.category);
        counter.title = window.LootI18n?.t('playlist_count') || t.category;
        counter.add(new Option('—', ''));
        for (let n = 0; n <= req; n++) counter.add(new Option(String(n), String(n)));
        const hasCount = state.progressMap.get('checklist:playlists')?.count != null || Number.isFinite(state.liveChecklist?.counts?.playlists);
        counter.value = hasCount ? String(cur) : '';
        counter.addEventListener('change', () => {
          const record = {
            itemKey: 'checklist:playlists', category: 'checklist', item_hash: 'playlists',
            count: counter.value === '' ? null : Number(counter.value), source: 'manual'
          };
          state.progressMap.set(record.itemKey, record);
          window.VodkaDB.setProgressItem(record).catch(() => showToast(window.LootI18n?.t('save_playlist_error', 'Could not save playlist count') || 'Could not save playlist count'));
          renderThresholdsAndOverall();
        });
        item.querySelector('.threshold-nums').replaceChildren(counter, '/' + reqTxt);
      }
      list.appendChild(item);
    }

    const storedPct = state.liveChecklist?.checklist?.overall?.stored;
    const overallPct = Number.isFinite(storedPct) ? storedPct : (weightTotal > 0 ? (weightedSum / weightTotal) * 100 : 0);
    const pctEl = document.getElementById('overall-pct');
    const barEl = document.getElementById('overall-bar');
    if (pctEl) pctEl.textContent = `${overallPct.toFixed(1)}%`;
    if (barEl) barEl.style.width = `${overallPct.toFixed(1)}%`;
  }

  function updateTabCounts() {
    for (const tabKey of [
      'collectibles',
      'vehicles',
      'gang_operations',
      'robberies',
      'weapons',
      'challenges',
      'trophies',
      'animals',
      'side_missions'
    ]) {
      const { done, total } = countCollectedInTab(tabKey);
      const el = document.getElementById(`tab-cnt-${tabKey}`);
      if (el) el.textContent = `${done}/${total}`;
    }
  }

  function updateCatalogSubcatDropdown() {
    const sel = document.getElementById('catalog-subcat-filter');
    if (!sel) return;
    const items = getExtendedTabItems(state.activeTab) || state.catalog[state.activeTab] || [];
    const counts = new Map();
    for (const it of items) {
      const key = String(it.sub || 'Other').trim();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    sel.innerHTML =
      `<option value="all">${escapeHtml(window.LootI18n?.t('all_categories', 'All categories') || 'All categories')} (${items.length})</option>` +
      sorted
        .map(([k, n]) => `<option value="${escapeHtml(k)}">${escapeHtml(formatSubcategoryLabel(state.activeTab, k))} (${n})</option>`)
        .join('');
    if (state.subcatFilter !== 'all' && !counts.has(state.subcatFilter)) {
      state.subcatFilter = 'all';
    }
    sel.value = state.subcatFilter;
  }

  function renderCatalogTable(resetLimit = false) {
    const tbody = document.getElementById('catalog-tbody');
    if (!tbody) return;
    const details = document.getElementById('unknown-finds');
    if (details) {
      const known = new Set(getExtendedTabItems('collectibles').map(item => item.hash));
      const extra = state.activeTab === 'collectibles' ? [...state.progressMap.values()]
        .filter(p => ['save_parser', 'backup'].includes(p.source) && p.category === 'collectibles' && p.collected &&
          /^[0-9a-f]{8}$/i.test(p.item_hash) && !known.has(p.item_hash))
        .map(p => '0x' + p.item_hash) : [];
      details.hidden = !extra.length;
      details.querySelector('summary').textContent = window.LootI18n.t('unknown_finds') + ' (' + extra.length + ')';
      details.querySelector('code').textContent = extra.join(' ');
    }
    if (resetLimit) {
      state.renderedRowsLimit = 300;
      const wrap = document.querySelector('.catalog-table-wrap');
      if (wrap) wrap.scrollTop = 0;
    }

    const items = getExtendedTabItems(state.activeTab) || state.catalog[state.activeTab] || [];
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = items.filter((item) => {
      const collected = itemDone(item);
      if (state.statusFilter === 'collected' && !collected) return false;
      if (state.statusFilter === 'remaining' && collected) return false;
      if (state.subcatFilter && state.subcatFilter !== 'all') {
        if (String(item.sub || 'Other').trim() !== state.subcatFilter) return false;
      }
      if (q) {
        const hay = `${item.name} ${item.rawName || ''} ${item.sub} ${item.desc || ''} ${item.hash}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty-hint">${window.LootI18n?.t('no_matching_items', 'No matching items.') || 'No matching items.'}</td></tr>`;
      return;
    }

    // Group cleanly by subcategory so Collectibles/Vehicles/etc. are never jumbled together
    const sorted = [...filtered].sort((a, b) => {
      if (a.isChallengeCategory && !b.isChallengeCategory) return -1;
      if (!a.isChallengeCategory && b.isChallengeCategory) return 1;
      if (a.isChallengeCategory && b.isChallengeCategory) return 0;
      const sc = String(a.sub || '').localeCompare(String(b.sub || ''));
      if (sc !== 0) return sc;
      return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
    });

    const limit = Math.max(300, state.renderedRowsLimit || 300);
    const slice = sorted.slice(0, limit);
    const frag = document.createDocumentFragment();
    let lastGroup = null;

    for (const item of slice) {
      const groupName = formatSubcategoryLabel(item.category, String(item.sub || 'Other').trim());
      if (groupName !== lastGroup) {
        lastGroup = groupName;
        const gtr = document.createElement('tr');
        gtr.className = 'catalog-group-row';
        const gtd = document.createElement('td');
        gtd.colSpan = 4;
        gtd.textContent = groupName;
        gtr.appendChild(gtd);
        frag.appendChild(gtr);
      }

      const collected = itemDone(item);
      const tr = document.createElement('tr');
      if (collected) tr.classList.add('is-collected');

      const tdCheck = document.createElement('td');
      tdCheck.className = 'col-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = collected;
      const displayName = localizedItemName(item.name, item.category, item.sub);
      cb.setAttribute('aria-label', `${window.LootI18n?.t('mark_item', 'Mark') || 'Mark'} ${displayName}`);
      if (item.isChallengeCategory) {
        cb.disabled = true;
        cb.title = window.LootI18n?.t('live_save_progress', 'Live in-game & save progress') || 'Live in-game & save progress';
      } else {
        cb.addEventListener('change', () => {
          toggleItemProgress(item, cb.checked, 'manual');
        });
      }
      tdCheck.appendChild(cb);

      const tdName = document.createElement('td');
      tdName.className = 'item-name';
      const iconKind = getCatalogIconKind(item);
      const iconSvg = window.GTA6Icons ? window.GTA6Icons.getIconSvg(iconKind) : '';
      let extraHtml = '';
      if (item.isChallengeCategory) {
        const pct = item.of > 0 ? Math.min(100, Math.round((item.done / item.of) * 100)) : 0;
        extraHtml = `<div class="ext-prog-bar"><div class="ext-prog-fill" style="width:${pct}%"></div></div>`;
      } else if (item.desc) {
        extraHtml = `<div class="muted" style="font-size:11px;margin-top:2px;">${escapeHtml(item.desc)}</div>`;
      }
      tdName.innerHTML = `<span class="cat-row-title"><span class="cat-row-icon">${iconSvg}</span><span>${escapeHtml(displayName)}</span></span>${extraHtml}`;

      const tdSub = document.createElement('td');
      const badge = document.createElement('span');
      if (item.grade) {
        badge.className = `trophy-badge trophy-${item.grade}`;
        badge.textContent = item.grade.toUpperCase();
      } else if (item.isChallengeCategory) {
        badge.className = 'cat-badge';
        badge.textContent = `${item.done}/${item.of}`;
      } else {
        badge.className = 'cat-badge';
        badge.textContent = formatSubcategoryLabel(item.category, item.sub);
      }
      tdSub.appendChild(badge);

      const tdMap = document.createElement('td');
      tdMap.className = 'col-map';
      if (Number.isFinite(item.wx) && Number.isFinite(item.wy)) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'btn-jump-map';
        jumpBtn.title = window.LootI18n?.t('show_on_map', 'Show on map') || 'Show on map';
        jumpBtn.textContent = '⌖';
        jumpBtn.addEventListener('click', () => {
          const itemHash = item.hash ? normalizeHash(item.hash) : '';
          let targetMarker = item.markerRef || state.markers.find((m) =>
            (item.placeId && m.id === item.placeId) ||
            (itemHash && m.gameHash && normalizeHash(m.gameHash) === itemHash) ||
            (Number.isFinite(m.wx) && Math.abs(m.wx - item.wx) < 0.05 && Math.abs(m.wy - item.wy) < 0.05 && (!item.markerSubcat || (m.subcatKey || m.catId) === item.markerSubcat))
          );
          if (!targetMarker) {
            targetMarker = {
              id: item.placeId || item.hash || `${state.activeTab}_${item.name}`,
              name: item.name || item.rawName || 'Location',
              subtitle: item.sub || '',
              desc: '',
              gameHash: item.hash || '',
              category: state.activeTab || 'collectibles',
              sectionTitle: String(state.activeTab || 'collectibles').toUpperCase(),
              catId: item.markerSubcat || '',
              subcatKey: item.markerSubcat || '',
              catName: item.sub || state.activeTab || 'Item',
              wx: item.wx,
              wy: item.wy,
              wz: Number.isFinite(item.wz) ? item.wz : null,
              x: (item.wx - LAND_WORLD.xMin) / (LAND_WORLD.xMax - LAND_WORLD.xMin),
              y: (LAND_WORLD.yMax - item.wy) / (LAND_WORLD.yMax - LAND_WORLD.yMin)
            };
          }
          jumpToMapMarker(targetMarker, 3.5);
        });
        tdMap.appendChild(jumpBtn);
      } else {
        tdMap.innerHTML = '<span class="muted">—</span>';
      }

      tr.append(tdCheck, tdName, tdSub, tdMap);
      frag.appendChild(tr);
    }

    if (sorted.length > slice.length) {
      const moreTr = document.createElement('tr');
      moreTr.className = 'catalog-more-row';
      const moreTd = document.createElement('td');
      moreTd.colSpan = 4;
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'btn btn-sm';
      moreBtn.textContent = window.LootI18n?.t('show_more_count', 'Show more ({shown} / {total})', { shown: slice.length, total: sorted.length }) || `Show more (${slice.length} / ${sorted.length})`;
      moreBtn.addEventListener('click', () => {
        state.renderedRowsLimit = (state.renderedRowsLimit || 300) + 400;
        renderCatalogTable(false);
      });
      moreTd.appendChild(moreBtn);
      moreTr.appendChild(moreTd);
      frag.appendChild(moreTr);
    }

    tbody.innerHTML = '';
    tbody.appendChild(frag);
  }

  async function toggleItemProgress(item, collected, source = 'manual', pos = null) {
    const itemKey = makeItemKey(item.category, item.hash);
    const record = {
      itemKey,
      category: item.category,
      item_hash: item.hash,
      item_name: item.name,
      collected: Boolean(collected),
      source,
      slotId: state.slotId,
      pos,
      updatedAt: Date.now()
    };
    state.progressMap.set(itemKey, record);
    const toPersist = [record];
    let touchedPin = false;
    // Keep map pin keys (m.id) and gameHash keys (card hash, weaponkit_*, gang/robbery hash) bidirectionally in sync
    if (item.hash) {
      const hNorm = normalizeHash(item.hash);
      for (const m of state.markers) {
        const mCat = m.category || 'landmarks';
        const pinCatCat = getPinCatalogCategory(m);
        if (mCat !== item.category && pinCatCat !== item.category) continue;
        const mId = normalizeHash(m.id || m.name);
        const mGh = m.gameHash ? normalizeHash(m.gameHash) : '';
        if (mGh && mGh === hNorm && mId && mId !== hNorm) {
          const pinKey = makeItemKey(mCat, mId);
          const pinRec = { ...record, category: mCat, itemKey: pinKey, item_hash: mId, item_name: m.name };
          state.progressMap.set(pinKey, pinRec);
          toPersist.push(pinRec);
          touchedPin = true;
        } else if (mId && mId === hNorm && mGh && mGh !== hNorm) {
          const kitKey = makeItemKey(pinCatCat, mGh);
          const kitRec = { ...record, category: pinCatCat, itemKey: kitKey, item_hash: mGh, item_name: m.name };
          state.progressMap.set(kitKey, kitRec);
          toPersist.push(kitRec);
          touchedPin = true;
        }
      }
    }
    try {
      for (const rec of toPersist) {
        await window.VodkaDB.setProgressItem(rec);
      }
    } catch (_err) {
      // non-fatal
    }
    updateTabCounts();
    renderThresholdsAndOverall();
    renderCatalogTable();
    if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
    if (touchedPin || item.category === 'weapons') renderMarkers();
  }

  // --- WebSocket Client ---

  function setWsStatusUI(status) {
    const dot = document.getElementById('ws-dot');
    const txt = document.getElementById('ws-status');
    if (!dot || !txt) return;
    dot.classList.remove('connected', 'reconnecting');
    const i18nKey = status === 'connected' ? 'ws_connected' : status === 'reconnecting' ? 'ws_reconnecting' : 'ws_offline';
    const fallback = status === 'connected' ? 'Connected' : status === 'reconnecting' ? 'Reconnecting…' : 'Offline';
    txt.setAttribute('data-i18n', i18nKey);
    if (status === 'connected') {
      dot.classList.add('connected');
    } else if (status === 'reconnecting') {
      dot.classList.add('reconnecting');
    }
    txt.textContent = window.LootI18n ? window.LootI18n.t(i18nKey, fallback) : fallback;
  }

  function handleTelemetry(msg) {
    state.lastTelemetry = msg;
    state.lastTelemetryAt = Date.now();
    refreshGameStatusPill();
    updateWaypointDistance();
    const pos = msg.pos || { x: 0, y: 0, z: 0 };
    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    setTxt('tel-x', Number(pos.x || 0).toFixed(1));
    setTxt('tel-y', Number(pos.y || 0).toFixed(1));
    setTxt('tel-z', Number(pos.z || 0).toFixed(1));
    const deg = ((-Number(msg.heading_rad || 0) * 180) / Math.PI + 360) % 360;
    setTxt('tel-hdg', `${Math.round(deg)}°`);
    setTxt('tel-mode', window.LootI18n?.t(msg.in_vehicle ? 'mode_vehicle' : 'mode_foot') || (msg.in_vehicle ? 'VEHICLE' : 'ON FOOT'));

    updatePlayerOnMap(msg);
  }

  function handleProgressUpdate(msg, silent = false) {
    // Import the snapshot in one transaction and redraw only once.
    if (msg.source === 'save_parser' && msg.items?.length && state.applySaveItems) {
      state.applySaveItems(msg.items);
      updateTabCounts();
      renderThresholdsAndOverall();
      renderCatalogTable();
      state.refreshSidebarCounts?.();
      renderMarkers();
      return;
    }
    // Handle multi-item runtime updates
    if (Array.isArray(msg.items) && msg.items.length > 1) {
      for (const sub of msg.items) {
        handleProgressUpdate({ ...sub, source: sub.source || msg.source || 'server' }, true);
      }
      if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
      renderMarkers();
      if (!silent) showToast(window.LootI18n?.t('synced_items', 'Synced {count} progress items', { count: msg.items.length }) || `Synced ${msg.items.length} progress items`);
      return;
    }

    if (msg.category === 'encounters' || msg.source === 'random_event' || isLegacyWeaponMark(msg)) {
      return;
    }
    const rawHash = msg.item_hash || msg.hash || msg.item_name || msg.name;
    const rawName = msg.item_name || msg.name || '';
    const normHash = normalizeHash(rawHash);
    const preferredCat = msg.category || 'collectibles';

    let matched = null;
    const searchOrder = [preferredCat, 'collectibles', 'weapons', 'vehicles', 'gang_operations', 'robberies'];
    for (const cat of searchOrder) {
      const list = state.catalog[cat];
      if (!Array.isArray(list)) continue;
      matched = list.find(
        (it) =>
          (normHash && normalizeHash(it.hash) === normHash) ||
          (cat !== 'weapons' && cat !== 'vehicles' && rawName && it.name && it.name.toLowerCase() === rawName.toLowerCase()) ||
          (cat !== 'weapons' && cat !== 'vehicles' && rawName && it.rawName && it.rawName.toLowerCase() === rawName.toLowerCase())
      );
      if (matched) break;
    }

    const item = matched || {
      category: state.catalog[preferredCat] ? preferredCat : 'collectibles',
      hash: normHash || `evt_${Date.now()}`,
      name: rawName || rawHash || 'Auto-Tracked Item'
    };

    if (state.progressMap.get(makeItemKey(item.category, item.hash))?.source === 'manual') return;
    toggleItemProgress(item, msg.collected !== false, msg.source || 'runtime_hook', msg.pos || null);

    // Also sync matching map pin(s) by exact hash/name
    let pinMatched = false;
    const rawNameLower = rawName ? rawName.toLowerCase() : '';
    for (const m of state.markers) {
      const mHash = normalizeHash(m.gameHash || m.id || '');
      const mNameLower = m.name ? m.name.toLowerCase() : '';
      const nameMatch =
        preferredCat !== 'vehicles' && m.category !== 'weapons' && rawNameLower &&
        mNameLower &&
        mNameLower === rawNameLower;
      if ((normHash && mHash && mHash === normHash) || nameMatch) {
        if (markMapPinCollected(m, msg.source || 'runtime_hook')) {
          pinMatched = true;
        }
      }
    }

    if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
    if (pinMatched) {
      renderMarkers();
      renderThresholdsAndOverall();
    }
    if (!silent) {
      showToast(window.LootI18n?.t('auto_marked', 'Auto-marked: {name} ({category})', {
        name: localizedItemName(item.name, item.category, item.sub),
        category: window.LootI18n?.t(`tab_${item.category}`, item.category)
      }) || `Auto-marked: ${item.name} (${item.category})`);
      playDiscoveryChime();
    }
  }

  function connectWebSocket() {
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    try {
      state.ws = new WebSocket(WS_URL);
    } catch (_err) {
      scheduleWsReconnect();
      return;
    }

    state.ws.onopen = () => {
      state.wsReconnectAttempt = 0;
      setWsStatusUI('connected');
      state.ws.send(JSON.stringify({type: 'get_state'}));
      if (state.wsPingTimer) clearInterval(state.wsPingTimer);
      state.wsPingTimer = setInterval(() => {
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 20000);
    };

    state.ws.onmessage = (event) => {
      let msg = null;
      try {
        msg = JSON.parse(event.data);
      } catch (_err) {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'pong') return;
      if (state.switchingProfile && msg.type !== 'telemetry') return;
      if (msg.type === 'state_snapshot' && msg.progress) {
        state.restoreSnapshot(msg.progress);
        return;
      }
      if (!state.gameSync && ['progress_update', 'gang_details', 'checklist_update', 'regions_update',
          'extended_progress_update'].includes(msg.type)) return;
      if (msg.type === 'telemetry') handleTelemetry(msg);
      else if (msg.type === 'progress_update') handleProgressUpdate(msg);
      else if (msg.type === 'gang_details' && msg.gangDetails) state.gangDetails = msg.gangDetails;
      else if (msg.type === 'checklist_update' && msg.checklist) {
        state.liveChecklist = msg.checklist;
        renderThresholdsAndOverall();
        updateTabCounts();
        if (state.activeTab === 'challenges' || state.activeTab === 'trophies') renderCatalogTable(false);
      } else if (msg.type === 'regions_update' && msg.exploredRegions) {
        state.exploredRegions = msg.exploredRegions;
        renderExploredRegions();
        if (state.activeTab === 'trophies') renderCatalogTable(false);
      } else if (msg.type === 'extended_progress_update' && msg.extendedProgress) {
        state.extendedProgress = msg.extendedProgress;
        if (typeof state.syncExtendedCompendiumProgress === 'function') {
          state.syncExtendedCompendiumProgress(msg.extendedProgress);
        }
        updateTabCounts();
        renderThresholdsAndOverall();
        if (['weapons', 'vehicles', 'challenges', 'trophies', 'animals', 'side_missions'].includes(state.activeTab)) {
          renderCatalogTable(false);
        }
      } else if (msg.type === 'waypoint_updated') {
        applyActiveWaypoint(msg.waypoint || null);
      } else if (msg.type === 'waypoint_ack') {
        if (msg.action === 'set') {
        showToast(msg.ok && msg.waypoint_active
            ? (window.LootI18n?.t('waypoint_set', '📍 In-game GPS Waypoint set!') || '📍 In-game GPS Waypoint set!')
            : (window.LootI18n?.t('waypoint_not_confirmed', '⚠ In-game GPS waypoint not confirmed') || '⚠ In-game GPS waypoint not confirmed'));
        } else if (msg.action === 'clear') {
          showToast(msg.ok && msg.waypoint_active === false
            ? (window.LootI18n?.t('waypoint_cleared', 'In-game GPS Waypoint cleared') || 'In-game GPS Waypoint cleared')
            : (window.LootI18n?.t('waypoint_clear_not_confirmed', '⚠ In-game GPS waypoint clear not confirmed') || '⚠ In-game GPS waypoint clear not confirmed'));
        }
      } else if (msg.type === 'plugin_sync') {
        handlePluginSyncStatus(msg);
      } else if (msg.type === 'calibration_updated') applyCalibrationState(msg);
    };

    state.ws.onerror = () => {
      // handled in onclose
    };

    state.ws.onclose = () => {
      if (state.wsPingTimer) {
        clearInterval(state.wsPingTimer);
        state.wsPingTimer = null;
      }
      state.ws = null;
      scheduleWsReconnect();
    };
  }

  const HIDEOUT_WATCH_BY_KEYWORD = [
    ['kingpin bowling', 'crowex013'],
    ['palmer fishing warehouse', 'crowex009'],
    ['leonida carrier warehouse', 'crowex011'],
    ['saber shipping facility', 'blancgiroux011'],
    ['casa guardia', 'crowex005'],
    ['kamar devon', 'novak006'],
    ['southside trap house', 'blancgiroux010'],
    ['watson bay safehouse', 'blancgiroux012']
  ];

  function renderExploredRegions() {
    const reg = state.exploredRegions || {};
    const visitedList = Array.isArray(reg.visited) ? reg.visited : [];
    const visitedCount = Number.isFinite(Number(reg.visitedCount)) ? Number(reg.visitedCount) : visitedList.length;
    const totalNamed = Number.isFinite(Number(reg.totalNamed)) && Number(reg.totalNamed) > 0 ? Number(reg.totalNamed) : 52;

    const badge = document.getElementById('regions-explored-badge');
    if (badge) {
      badge.textContent = window.LootI18n?.t('explored_regions', '{visited} / {total} explored', { visited: visitedCount, total: totalNamed }) || `${visitedCount} / ${totalNamed} explored`;
      badge.classList.toggle('has-progress', visitedCount > 0);
      if (visitedList.length) {
        const preview = visitedList.slice(0, 10).map((r) => r.name || r.slug).join(', ');
        badge.title = `${window.LootI18n?.t('explored_regions_title', '{visited}/{total} regions explored', { visited: visitedCount, total: totalNamed }) || `${visitedCount}/${totalNamed} regions explored`}: ${preview}${visitedList.length > 10 ? ' ...' : ''}`;
      }
    }

    const slugs = visitedList.map((r) => String(r && (r.slug || r.name) || '').toLowerCase());
    document.querySelectorAll('.chip[data-region]').forEach((chip) => {
      const key = chip.getAttribute('data-region');
      if (!key || key === 'all') {
        chip.classList.toggle('is-visited', visitedCount > 0);
        return;
      }
      const rx = REGION_CHIP_MATCHERS[key];
      const matched = rx ? slugs.some((s) => rx.test(s)) : false;
      chip.classList.toggle('is-visited', matched);
    });
  }

  function initGlobalMapSearch() {
    const input = document.getElementById('map-global-search');
    const resultsEl = document.getElementById('map-search-results');
    if (!input || !resultsEl) return;

    let currentMatches = [];

    const closeResults = () => {
      resultsEl.classList.add('hidden');
      resultsEl.hidden = true;
      resultsEl.innerHTML = '';
    };

    const showResults = () => {
      resultsEl.classList.remove('hidden');
      resultsEl.hidden = false;
    };

    const renderMatches = (query) => {
      const q = String(query || '').trim().toLowerCase();
      if (q.length < 2) {
        closeResults();
        currentMatches = [];
        return;
      }
      const prefixHits = [];
      const subHits = [];
      for (const m of state.markers) {
        const name = String(m.name || '').toLowerCase();
        const sub = String(m.subtitle || '').toLowerCase();
        const cat = String(m.catName || '').toLowerCase();
        const reg = String(m.region || '').toLowerCase();
        const gh = String(m.gameHash || '').toLowerCase();
        if (name.startsWith(q)) prefixHits.push(m);
        else if (name.includes(q) || sub.includes(q) || cat.includes(q) || reg.includes(q) || gh.includes(q)) {
          subHits.push(m);
        }
        if (prefixHits.length >= 18 && subHits.length >= 18) break;
      }
      currentMatches = [...prefixHits, ...subHits].slice(0, 18);
      resultsEl.innerHTML = '';
      if (!currentMatches.length) {
        resultsEl.innerHTML = `<div class="map-search-empty">${window.LootI18n?.t('no_matching_markers', 'No matching markers') || 'No matching markers'}</div>`;
        showResults();
        return;
      }
      for (const m of currentMatches) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'map-search-item';
        const svgHtml = window.GTA6Icons ? window.GTA6Icons.getMarkerSvg(m) : '';
        const foundBadge = isMarkerFound(m) ? '<span class="map-search-found">✓</span>' : '';
        btn.innerHTML = `
          <span class="map-search-item-icon">${svgHtml}</span>
          <span class="map-search-item-text">
            <span class="map-search-item-title">${escapeHtml(m.name || m.id)}${foundBadge}</span>
            <span class="map-search-item-sub">${escapeHtml([m.catName, m.subtitle].filter(Boolean).join(' • '))}</span>
          </span>
        `;
        btn.addEventListener('click', () => {
          jumpToMapMarker(m, 3.25);
          closeResults();
        });
        resultsEl.appendChild(btn);
      }
      showResults();
    };

    input.addEventListener('input', () => renderMatches(input.value));
    input.addEventListener('focus', () => {
      if (input.value.trim().length >= 2) renderMatches(input.value);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeResults();
        input.blur();
      } else if (e.key === 'Enter' && currentMatches.length > 0) {
        e.preventDefault();
        jumpToMapMarker(currentMatches[0], 3.25);
        closeResults();
      }
    });
    document.addEventListener('click', (e) => {
      if (!resultsEl.contains(e.target) && e.target !== input) closeResults();
    });
  }

  function clearTrail() {
    state.trail = [];
    state.trailPolyline?.setLatLngs([]);
    renderCanvasMap();
  }

  function syncMapButtons() {
    for (const [id, key, enabled] of [
      ['btn-trail', 'trail', state.trailEnabled],
      ['btn-hide-found', 'hide_found', Boolean(state.hideFound)]
    ]) {
      const button = document.getElementById(id);
      if (!button) continue;
      button.classList.toggle('active', enabled);
      button.setAttribute('aria-pressed', String(enabled));
      button.dataset.i18n = key + (enabled ? '_on' : '_off');
      if (window.LootI18n) button.textContent = window.LootI18n.t(button.dataset.i18n);
    }
    document.getElementById('btn-clear-trail').disabled = !state.trailEnabled;
  }

  function filterStorageKey() {
    return 'lootgoblin_filters_v1:' + window.VodkaDB.getActiveProfileId();
  }

  function saveFilters(custom = false) {
    if (!state.activeSubcats || !state.defaultSubcats) return;
    if (custom) document.querySelector('#filter-presets .active')?.classList.remove('active');
    const filters = {
      subcats: [...state.activeSubcats],
      preset: document.querySelector('#filter-presets .active')?.dataset.preset,
      region: state.activeRegion,
      hideFound: Boolean(state.hideFound),
      trailEnabled: state.trailEnabled,
      tab: state.activeTab,
      status: state.statusFilter,
      subcategory: state.subcatFilter,
      search: state.searchQuery
    };
    try {
      localStorage.setItem(filterStorageKey(), JSON.stringify(filters));
    } catch {
      showToast(window.LootI18n?.t('save_filters_error', 'Could not save filter preferences') || 'Could not save filter preferences');
    }
  }

  function restoreFilters() {
    if (!state.defaultSubcats) return;
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(filterStorageKey())) || {};
    } catch {
      // Ignore malformed preferences without touching profile progress.
    }
    state.activeSubcats = new Set(Array.isArray(saved.subcats)
      ? saved.subcats.filter(key => state.allSubcatKeys.has(key))
      : state.defaultSubcats);
    function selectButton(selector, key, value, fallback) {
      const buttons = [...document.querySelectorAll(selector)];
      const selection = buttons.some(b => b.dataset[key] === value) ? value : fallback;
      for (const b of buttons) b.classList.toggle('active', b.dataset[key] === selection);
      return selection;
    }
    selectButton('#filter-presets .preset-btn', 'preset', saved.preset, null);
    state.activeRegion = selectButton('#region-chips .chip', 'region', saved.region, 'all');
    state.activeTab = selectButton('#catalog-tabs .tab', 'tab', saved.tab, 'collectibles');
    state.hideFound = saved.hideFound === true;
    state.trailEnabled = saved.trailEnabled !== false;
    state.searchQuery = typeof saved.search === 'string' ? saved.search : '';
    state.statusFilter = ['collected', 'remaining'].includes(saved.status) ? saved.status : 'all';
    state.subcatFilter = typeof saved.subcategory === 'string' ? saved.subcategory : 'all';
    document.getElementById('catalog-status-filter').value = state.statusFilter;
    document.getElementById('catalog-search').value = state.searchQuery;
    updateCatalogSubcatDropdown();
    clearTrail();
    syncMapButtons();
  }

  function setProfileSync(enabled) {
    const id = window.VodkaDB.getActiveProfileId();
    const key = 'lootgoblin:sync:' + id;
    try {
      if (enabled !== undefined) localStorage.setItem(key, String(enabled));
      state.gameSync = localStorage.getItem(key) !== 'false';
    } catch {
      state.gameSync = enabled ?? (id === 'default');
      showToast(window.LootI18n?.t('save_profile_error', 'Could not save profile sync settings') || 'Could not save profile sync settings');
    }
    document.getElementById('profile-sync').checked = state.gameSync;
  }

  function initProfileControls(applyServerProgressFn) {
    const select = document.getElementById('profile-select');
    const newBtn = document.getElementById('btn-profile-new');
    const resetBtn = document.getElementById('btn-reset-manual');
    if (!select) return;

    const refreshDropdown = () => {
      const profiles = window.VodkaDB.getProfiles();
      const activeId = window.VodkaDB.getActiveProfileId();
      select.innerHTML = '';
      for (const p of profiles) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        if (p.id === activeId) opt.selected = true;
        select.appendChild(opt);
      }
    };

    let revision = 0;
    const reloadActiveProfile = async () => {
      const current = ++revision;
      setProfileSync();
      state.switchingProfile = true;
      try {
        restoreFilters();
        const [records, keys] = await Promise.all([window.VodkaDB.getAllProgress(),
          window.VodkaDB.getMeta('unnamed:' + window.VodkaDB.getActiveProfileId())]);
        if (current !== revision) return;
        state.backupKeys = keys;
        state.progressMap.clear();
        let hadLegacyRandomEvents = false;
        for (const r of records) {
          if (!r || !r.itemKey || isLegacyWeaponMark(r)) continue;
          if (r.source === 'random_event') {
            hadLegacyRandomEvents = true;
            continue;
          }
          state.progressMap.set(r.itemKey, r);
        }
        if (hadLegacyRandomEvents && typeof window.VodkaDB.clearProgressBySource === 'function') {
          window.VodkaDB.clearProgressBySource('random_event').catch(() => {});
        }
        const latestServer = (await fetchJsonSafe('/api/progress')) || state.lastServerProgress;
        if (current !== revision) return;
        if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify({type:'get_state'}));
        if (typeof applyServerProgressFn === 'function' && latestServer) {
          applyServerProgressFn(latestServer, { persist: false });
        }
        if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
        renderMarkers();
        updateTabCounts();
        renderThresholdsAndOverall();
        updateCatalogSubcatDropdown();
        renderCatalogTable(true);
        renderExploredRegions();
      } catch {
      showToast(window.LootI18n?.t('load_profile_error', 'Could not load profile progress') || 'Could not load profile progress');
      } finally {
        if (current === revision) state.switchingProfile = false;
      }
    };

    refreshDropdown();

    document.getElementById('profile-sync').addEventListener('change', async event => {
      setProfileSync(event.target.checked);
      await reloadActiveProfile();
    });

    select.addEventListener('change', async () => {
      window.VodkaDB.setActiveProfile(select.value);
      await reloadActiveProfile();
      const chosen = select.options[select.selectedIndex];
        showToast(window.LootI18n?.t('profile_switched', 'Profile switched: {name}', { name: chosen ? chosen.textContent : select.value }) || `Profile switched: ${chosen ? chosen.textContent : select.value}`);
    });

    if (newBtn) {
      newBtn.addEventListener('click', async () => {
        const name = window.prompt('New playthrough profile name:', `Playthrough ${window.VodkaDB.getProfiles().length + 1}`);
        if (!name || !name.trim()) return;
        const created = window.VodkaDB.createProfile(name.trim());
        window.VodkaDB.setActiveProfile(created.id);
        setProfileSync(false);
        refreshDropdown();
        await reloadActiveProfile();
        showToast(window.LootI18n?.t('profile_created', 'Created profile: {name}', { name: created.name }) || `Created profile: ${created.name}`);
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        if (!window.confirm(window.LootI18n?.t('reset_manual_confirm', 'Reset all manual checkmarks for the active profile? Auto-detected game and save progress will be kept.') || 'Reset all manual checkmarks for the active profile? Auto-detected game and save progress will be kept.')) {
          return;
        }
        await window.VodkaDB.clearManualProgress();
        await reloadActiveProfile();
        showToast(window.LootI18n?.t('manual_marks_cleared', 'Manual marks cleared (auto-detected progress preserved)') || 'Manual marks cleared (auto-detected progress preserved)');
      });
    }
  }

  function playDiscoveryChime() {
    if (!state.soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!state.audioCtx) state.audioCtx = new Ctx();
      if (state.audioCtx.state === 'suspended') state.audioCtx.resume().catch(() => {});
      const now = state.audioCtx.currentTime;
      const playTone = (freq, start, dur) => {
        const osc = state.audioCtx.createOscillator();
        const gain = state.audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.08, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
        osc.connect(gain);
        gain.connect(state.audioCtx.destination);
        osc.start(start);
        osc.stop(start + dur);
      };
      playTone(587.33, now, 0.14);
      playTone(880.0, now + 0.09, 0.22);
    } catch (_err) {
      // ignore Web Audio restriction
    }
  }

  function refreshGameStatusPill() {
    const pill = document.getElementById('game-pill');
    const txt = document.getElementById('game-status');
    if (!pill || !txt) return;
    const isLive = state.lastTelemetryAt > 0 && Date.now() - state.lastTelemetryAt < 10000;
    pill.classList.toggle('is-live', isLive);
    if (window.LootI18n) {
      txt.textContent = window.LootI18n.t(isLive ? 'game_live' : 'game_idle');
    } else {
      txt.textContent = isLive ? 'Game: Live' : 'Game: Idle';
    }
  }

  function customPinsStorageKey() {
    const pid = window.VodkaDB && typeof window.VodkaDB.getActiveProfileId === 'function' ? window.VodkaDB.getActiveProfileId() : 'default';
    return `lootgoblin_custom_pins_${pid}`;
  }

  function loadCustomPinsForProfile() {
    try {
      const raw = localStorage.getItem(customPinsStorageKey());
      const arr = raw ? JSON.parse(raw) : [];
      state.customPins = Array.isArray(arr) ? arr.filter((p) => p && Number.isFinite(p.wx) && Number.isFinite(p.wy)) : [];
    } catch (_err) {
      state.customPins = [];
    }
    renderMarkers();
  }

  function saveCustomPinsForProfile() {
    try {
      localStorage.setItem(customPinsStorageKey(), JSON.stringify(state.customPins));
    } catch (_err) {
      // ignore
    }
  }

  function addCustomPin(name, desc, wx, wy) {
    const pin = {
      id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      isCustomPin: true,
      category: 'notes',
      sectionTitle: 'CUSTOM NOTES',
      catId: 'custom-note',
      subcatKey: 'custom-note',
      catName: 'Custom Note',
      name: String(name || 'Custom Note'),
      subtitle: 'Personal Note',
      desc: String(desc || ''),
      wx: Number(wx),
      wy: Number(wy),
      wz: 20,
      x: (wx - LAND_WORLD.xMin) / (LAND_WORLD.xMax - LAND_WORLD.xMin),
      y: (LAND_WORLD.yMax - wy) / (LAND_WORLD.yMax - LAND_WORLD.yMin)
    };
    state.customPins.push(pin);
    saveCustomPinsForProfile();
    renderMarkers();
    showToast(window.LootI18n?.t('pin_added', 'Added custom pin: {name}', { name: pin.name }) || `Added custom pin: ${pin.name}`);
  }

  function removeCustomPin(id) {
    state.customPins = state.customPins.filter((p) => p.id !== id);
    saveCustomPinsForProfile();
    renderMarkers();
    showToast(window.LootI18n?.t('pin_removed', 'Custom note pin removed') || 'Custom note pin removed');
  }

  function updateWaypointDistance() {
    const textEl = document.getElementById('waypoint-pill-text');
    if (!textEl || !state.activeWaypoint) return;
    const wp = state.activeWaypoint;
    let distStr = '';
    const pos = state.lastTelemetry && state.lastTelemetry.pos;
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      const d = Math.hypot(wp.x - pos.x, wp.y - pos.y);
      distStr = d >= 1000 ? ` (${(d / 1000).toFixed(1)}km)` : ` (${Math.round(d)}m)`;
    }
    textEl.textContent = `📍 ${wp.name || window.LootI18n?.t('waypoint', 'Waypoint') || 'Waypoint'}${distStr}`;
  }

  function applyActiveWaypoint(wp) {
    state.activeWaypoint = wp && Number.isFinite(wp.x) && Number.isFinite(wp.y) ? wp : null;
    const pill = document.getElementById('waypoint-pill');
    if (pill) {
      if (state.activeWaypoint) {
        pill.classList.remove('hidden');
        pill.hidden = false;
        updateWaypointDistance();
      } else {
        pill.classList.add('hidden');
        pill.hidden = true;
      }
    }
    if (state.waypointLayer && window.L) {
      state.waypointLayer.clearLayers();
      if (state.activeWaypoint) {
        const ll = worldToLatLng(state.activeWaypoint.x, state.activeWaypoint.y);
        const icon = window.L.divIcon({
          className: 'gta6-wp-pin',
          html: '<span style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:rgba(168,85,247,0.92);border:2px solid #fff;box-shadow:0 0 12px rgba(192,132,252,0.95);font-size:13px;">📍</span>',
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        });
        window.L.marker(ll, { icon, interactive: false }).addTo(state.waypointLayer);
      }
    }
  }

  function handlePluginSyncStatus(ps) {
    if (!ps || !ps.status) return;
    const key = `${ps.status}:${Array.isArray(ps.updatedFiles) ? ps.updatedFiles.join(',') : ''}`;
    if (key === state.lastNotifiedPluginSync) return;
    if (ps.status === 'updated' && Array.isArray(ps.updatedFiles) && ps.updatedFiles.length > 0) {
      state.lastNotifiedPluginSync = key;
      showToast(window.LootI18n?.t('plugin_updated', '✓ In-game plugin auto-updated ({files})', { files: ps.updatedFiles.join(', ') }) || `✓ In-game plugin auto-updated (${ps.updatedFiles.join(', ')})`);
    } else if (ps.status === 'locked') {
      state.lastNotifiedPluginSync = key;
      showToast(window.LootI18n?.t('close_game_update', '⏳ Close the game to finish updating auto_tracker.asi') || '⏳ Close the game to finish auto-updating auto_tracker.asi');
    }
  }

  async function setGameWaypoint(wx, wy, wz, name) {
    try {
      const res = await fetch('/api/game/waypoint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x: wx, y: wy, z: wz, name })
      });
      const json = await res.json();
      if (json && json.ok && json.waypoint) {
        applyActiveWaypoint(json.waypoint);
        if (!json.gameLive) showToast(window.LootI18n?.t('waypoint_saved_no_live', 'Waypoint saved on the dashboard. No live game telemetry.') || 'Waypoint saved on the dashboard. No live game telemetry.');
        if (json.pluginOutdated) {
          showToast(window.LootI18n?.t('plugin_outdated', '⚠ auto_tracker.asi is outdated! Open ⚙ Setup → Install Plugin and restart the game.') || '⚠ Installed auto_tracker.asi is outdated! Open ⚙ Setup → Install Plugin & restart game.');
        }
      } else {
        showToast(json?.error || window.LootI18n?.t('waypoint_request_failed', 'Waypoint request failed') || 'Waypoint request failed');
      }
    } catch (err) {
      showToast(window.LootI18n?.t('waypoint_error', 'Waypoint error: {error}', { error: err.message }) || `Waypoint error: ${err.message}`);
    }
  }

  async function clearGameWaypoint() {
    try {
      const res = await fetch('/api/game/waypoint', { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      applyActiveWaypoint(null);
    } catch (err) {
      showToast(window.LootI18n?.t('waypoint_error', 'Waypoint error: {error}', { error: err.message }) || `Waypoint error: ${err.message}`);
    }
  }

  function renderRouteOverlay() {
    if (state.routeLayer && window.L) {
      state.routeLayer.clearLayers();
      if (state.routePoints.length >= 2) {
        window.L.polyline(
          state.routePoints.map((p) => p.latlng),
          { color: '#ff2e93', weight: 3, opacity: 0.9, dashArray: '6 5' }
        ).addTo(state.routeLayer);
      }
      state.routePoints.forEach((p, idx) => {
        const icon = window.L.divIcon({
          className: 'gta6-route-pin',
          html: `<span style="display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:#ff2e93;color:#fff;font-size:11px;font-weight:800;border:2px solid #fff;">${idx + 1}</span>`,
          iconSize: [20, 20],
          iconAnchor: [10, 10]
        });
        window.L.marker(p.latlng, { icon }).bindTooltip(`${idx + 1}. ${p.label || 'Stop'}`).addTo(state.routeLayer);
      });
    }
    const clearBtn = document.getElementById('btn-route-clear');
    if (clearBtn) {
      let totalDist = 0;
      for (let i = 1; i < state.routePoints.length; i += 1) {
        totalDist += Math.hypot(
          state.routePoints[i].wx - state.routePoints[i - 1].wx,
          state.routePoints[i].wy - state.routePoints[i - 1].wy
        );
      }
      const hasStops = state.routePoints.length > 0;
      clearBtn.classList.toggle('hidden', !hasStops);
      clearBtn.hidden = !hasStops;
      if (hasStops) {
        const dStr = totalDist >= 1000 ? `${(totalDist / 1000).toFixed(2)}km` : `${Math.round(totalDist)}m`;
        clearBtn.textContent = window.LootI18n?.t('clear_route_count', 'Clear Route ({count} • {distance})', { count: state.routePoints.length, distance: dStr }) || `Clear Route (${state.routePoints.length} • ${dStr})`;
      }
    }
  }

  function appendRoutePoint(pt) {
    state.routePoints.push(pt);
    renderRouteOverlay();
  }

  function clearRoute() {
    state.routePoints = [];
    renderRouteOverlay();
  }

  function initV13Controls(applyPresetFn) {
    const soundBtn = document.getElementById('btn-sound-toggle');
    if (soundBtn) {
      const syncSoundUi = () => {
        soundBtn.textContent = state.soundEnabled ? '🔊' : '🔇';
        soundBtn.classList.toggle('active', state.soundEnabled);
      };
      syncSoundUi();
      soundBtn.addEventListener('click', () => {
        state.soundEnabled = !state.soundEnabled;
        localStorage.setItem('lootgoblin_sound', state.soundEnabled ? '1' : '0');
        syncSoundUi();
        if (state.soundEnabled) playDiscoveryChime();
      });
    }

    const syncDynamicI18n = () => {
      if (window.LootI18n) {
        window.LootI18n.apply();
        document.querySelectorAll('[data-lang-select]').forEach((button) => {
          const selected = button.dataset.langSelect === window.LootI18n.getLang();
          button.classList.toggle('active', selected);
          button.setAttribute('aria-pressed', String(selected));
        });
        syncMapButtons();
        updateCatalogSubcatDropdown();
        renderCatalogTable(false);
        state.refreshSidebarCounts?.();
        const followBtn = document.getElementById('btn-follow');
        if (followBtn) followBtn.textContent = window.LootI18n.t(state.followPlayer ? 'follow_on' : 'follow_off');
        const modeEl = document.getElementById('tel-mode');
        if (modeEl) modeEl.textContent = window.LootI18n.t(state.lastTelemetry?.in_vehicle ? 'mode_vehicle' : 'mode_foot');
        window.syncVodkaUILanguage?.();
        const rtEl = document.getElementById('btn-route-mode');
        if (rtEl) rtEl.textContent = window.LootI18n.t(state.routeMode ? 'route_on' : 'route_off');
      }
      refreshGameStatusPill();
    };
    document.querySelectorAll('[data-lang-select]').forEach((langButton) => {
      langButton.addEventListener('click', () => {
        if (!window.LootI18n) return;
        window.LootI18n.setLang(langButton.dataset.langSelect);
        syncDynamicI18n();
      });
    });
    syncDynamicI18n();

    document.getElementById('btn-trail')?.addEventListener('click', () => {
      state.trailEnabled = !state.trailEnabled;
      clearTrail();
      syncMapButtons();
      saveFilters();
    });

    const routeBtn = document.getElementById('btn-route-mode');
    if (routeBtn) {
      routeBtn.addEventListener('click', () => {
        state.routeMode = !state.routeMode;
        routeBtn.classList.toggle('active', state.routeMode);
        routeBtn.textContent = window.LootI18n
          ? window.LootI18n.t(state.routeMode ? 'route_on' : 'route_off')
          : `Route: ${state.routeMode ? 'ON' : 'OFF'}`;
        showToast(window.LootI18n?.t(state.routeMode ? 'route_planner_on' : 'route_planner_off'));
      });
    }

    document.getElementById('btn-route-clear')?.addEventListener('click', clearRoute);
    document.getElementById('btn-waypoint-clear')?.addEventListener('click', clearGameWaypoint);

    document.querySelectorAll('#filter-presets .preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#filter-presets .preset-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (typeof applyPresetFn === 'function') applyPresetFn(btn.getAttribute('data-preset'));
        saveFilters();
      });
    });

    const wsEl = document.getElementById('workspace');
    document.querySelectorAll('#mobile-nav .mob-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pane = btn.getAttribute('data-mob-pane') || 'map';
        document.querySelectorAll('#mobile-nav .mob-nav-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (wsEl) wsEl.setAttribute('data-mobile-pane', pane === 'search' ? 'map' : pane);
        if (pane === 'search') {
          setTimeout(() => document.getElementById('map-global-search')?.focus(), 50);
        }
        if (state.useLeaflet && state.map) {
          setTimeout(() => state.map.invalidateSize(), 60);
        }
      });
    });

    window.addEventListener('lootgoblin:recheck-updates', (e) => {
      const detail = e && e.detail && typeof e.detail === 'object' ? e.detail : null;
      checkAppUpdates(true, detail, !detail);
    });
    initAppUpdaterModal();
    setInterval(refreshGameStatusPill, 2000);
    setInterval(() => checkAppUpdates(false), 10 * 60 * 1000);
  }

  function formatBytesMb(bytes) {
    const n = Number(bytes) || 0;
    if (!n) return '—';
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function populateAppUpdateModal(info) {
    const curEl = document.getElementById('upd-current-version');
    const latEl = document.getElementById('upd-latest-version');
    const sizeEl = document.getElementById('upd-package-size');
    const ghEl = document.getElementById('upd-github-link');
    const installBtn = document.getElementById('btn-upd-install');
    const errEl = document.getElementById('upd-error-box');
    const progWrap = document.getElementById('upd-progress-wrap');
    const progBar = document.getElementById('upd-progress-bar');
    const statusTxt = document.getElementById('upd-status-text');

    if (curEl) curEl.textContent = info?.currentVersion ? `v${info.currentVersion}` : '—';
    if (latEl) latEl.textContent = info?.latestVersion ? `v${info.latestVersion}` : '—';
    if (sizeEl) sizeEl.textContent = formatBytesMb(info?.downloadSize);
    if (ghEl && info?.releaseUrl) ghEl.href = info.releaseUrl;
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    if (progWrap) progWrap.classList.add('hidden');
    if (progBar) progBar.style.width = '0%';
    if (statusTxt) statusTxt.textContent = 'Preparing…';
    if (installBtn) {
      installBtn.disabled = !(info && (info.downloadUrl || info.canSelfUpdate));
    }
  }

  function openAppUpdateModal(customInfo = null) {
    const modal = document.getElementById('app-update-modal');
    if (!modal) return;
    const info = customInfo || state.latestUpdateInfo || {};
    if (customInfo) state.latestUpdateInfo = customInfo;
    populateAppUpdateModal(info);
    modal.classList.remove('hidden');
  }
  window.openAppUpdateModal = openAppUpdateModal;

  function initAppUpdaterModal() {
    const pill = document.getElementById('btn-app-update');
    const modal = document.getElementById('app-update-modal');
    const closeBtn = document.getElementById('btn-upd-close');
    const cancelBtn = document.getElementById('btn-upd-cancel');
    const installBtn = document.getElementById('btn-upd-install');
    const progWrap = document.getElementById('upd-progress-wrap');
    const progBar = document.getElementById('upd-progress-bar');
    const statusTxt = document.getElementById('upd-status-text');
    const errEl = document.getElementById('upd-error-box');

    let statusTimer = null;
    let healthTimer = null;

    const closeModal = () => {
      if (modal) modal.classList.add('hidden');
    };

    if (pill) {
      pill.addEventListener('click', () => openAppUpdateModal(state.latestUpdateInfo));
    }
    closeBtn?.addEventListener('click', closeModal);
    cancelBtn?.addEventListener('click', closeModal);
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
      });
    }

    const waitForServerRestart = () => {
      if (statusTimer) {
        clearInterval(statusTimer);
        statusTimer = null;
      }
      if (healthTimer) return;
      if (progBar) progBar.style.width = '100%';
      if (statusTxt) statusTxt.textContent = 'Restarting LootGoblin Tracker… waiting for backend…';

      const started = Date.now();
      let sawDown = false;
      healthTimer = setInterval(async () => {
        if (Date.now() - started > 90000) {
          clearInterval(healthTimer);
          healthTimer = null;
          if (errEl) {
            errEl.textContent = 'Server took too long to restart. Launch LootGoblinTracker.exe if needed and refresh this tab.';
            errEl.classList.remove('hidden');
          }
          return;
        }
        try {
          const res = await fetch('/api/health', { cache: 'no-store' });
          if (res.ok) {
            const h = await res.json().catch(() => null);
            const curTarget = state.latestUpdateInfo?.latestVersion;
            if (sawDown || (h && curTarget && h.version === curTarget) || Date.now() - started > 4000) {
              clearInterval(healthTimer);
              healthTimer = null;
              if (statusTxt) statusTxt.textContent = 'Updated! Reloading dashboard…';
              window.location.reload();
            }
          } else {
            sawDown = true;
          }
        } catch {
          sawDown = true;
        }
      }, 800);
    };

    installBtn?.addEventListener('click', async () => {
      const info = state.latestUpdateInfo || {};
      if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
      }
      if (progWrap) progWrap.classList.remove('hidden');
      if (progBar) progBar.style.width = '5%';
      if (statusTxt) statusTxt.textContent = 'Starting local self-update…';
      installBtn.disabled = true;

      try {
        const res = await fetch('/api/app/self-update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetVersion: info.latestVersion || '',
            downloadUrl: info.downloadUrl || '',
            checksumUrl: info.checksumUrl || '',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        installBtn.disabled = false;
        if (errEl) {
          errEl.textContent = err && err.message ? err.message : 'Failed to start update.';
          errEl.classList.remove('hidden');
        }
        return;
      }

      if (statusTimer) clearInterval(statusTimer);
      statusTimer = setInterval(async () => {
        try {
          const stRes = await fetch('/api/app/self-update/status', { cache: 'no-store' });
          if (!stRes.ok) {
            waitForServerRestart();
            return;
          }
          const st = await stRes.json();
          if (progBar && typeof st.percent === 'number') {
            progBar.style.width = `${Math.max(4, Math.min(100, st.percent))}%`;
          }
          if (statusTxt) {
            const mbNote = st.totalBytes > 0
              ? ` (${formatBytesMb(st.downloadedBytes)} / ${formatBytesMb(st.totalBytes)})`
              : '';
            statusTxt.textContent = `${st.step || st.state}${st.state === 'downloading' ? mbNote : ''}`;
          }
          if (st.state === 'restarting') {
            waitForServerRestart();
          } else if (st.state === 'error') {
            clearInterval(statusTimer);
            statusTimer = null;
            installBtn.disabled = false;
            if (errEl) {
              errEl.textContent = st.error || 'Self-update failed.';
              errEl.classList.remove('hidden');
            }
          }
        } catch {
          waitForServerRestart();
        }
      }, 350);
    });
  }

  async function checkAppUpdates(forceHide = false, prefetched = null, forceFresh = false) {
    if (!localDashboard) return;
    const pill = document.getElementById('btn-app-update');
    if (!pill) return;
    const res = prefetched || (await fetchJsonSafe(`/api/app/update-check${forceFresh ? '?force=1' : ''}`));
    if (res) {
      state.latestUpdateInfo = res;
    }
    if (res && res.updateAvailable && res.releaseUrl) {
      pill.textContent = `⬆ Update v${res.latestVersion}`;
      pill.title = `v${res.currentVersion} → v${res.latestVersion} (${res.canSelfUpdate ? 'Local In-App Update' : 'GitHub Release'})`;
      pill.classList.remove('hidden');
      pill.hidden = false;
    } else if (forceHide) {
      pill.classList.add('hidden');
      pill.hidden = true;
    }
  }

  function scheduleWsReconnect() {
    if (state.wsReconnectTimer) return;
    state.wsReconnectAttempt += 1;
    const delay = Math.min(1000 * Math.pow(2, state.wsReconnectAttempt - 1), 30000);
    setWsStatusUI('reconnecting');
    state.wsReconnectTimer = setTimeout(() => {
      state.wsReconnectTimer = null;
      connectWebSocket();
    }, delay);
  }

  // --- Event Bindings ---

  function bindUiEvents() {
    // View switcher
    document.querySelectorAll('.view-switcher button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-view');
        document.querySelectorAll('.view-switcher button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const ws = document.getElementById('workspace');
        if (ws) ws.setAttribute('data-view', view);
        if (state.useLeaflet && state.map) {
          setTimeout(() => state.map.invalidateSize(), 60);
        } else {
          renderCanvasMap();
        }
      });
    });

    // Region filter chips
    document.querySelectorAll('#region-chips .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#region-chips .chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        state.activeRegion = chip.getAttribute('data-region') || 'all';
        saveFilters();
        renderMarkers();
      });
    });

    // Category checkboxes
    document.querySelectorAll('.cat-toggle').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) state.activeCategories.add(cb.value);
        else state.activeCategories.delete(cb.value);
        renderMarkers();
      });
    });

    // Follow player
    const followBtn = document.getElementById('btn-follow');
    if (followBtn) {
      followBtn.addEventListener('click', () => {
        state.followPlayer = !state.followPlayer;
        followBtn.classList.toggle('active', state.followPlayer);
        followBtn.textContent = window.LootI18n?.t(state.followPlayer ? 'follow_on' : 'follow_off') || `Follow Player: ${state.followPlayer ? 'ON' : 'OFF'}`;
      });
    }

    document.getElementById('btn-clear-trail')?.addEventListener('click', clearTrail);

    // Toggle gtadb.org tiles
    document.getElementById('chk-tiles')?.addEventListener('change', (e) => {
      state.tilesEnabled = Boolean(e.target.checked);
      if (state.useLeaflet && state.map && state.tileLayer) {
        if (state.tilesEnabled) state.tileLayer.addTo(state.map);
        else state.map.removeLayer(state.tileLayer);
      }
    });

    // Calibration controls
    document.getElementById('btn-calibrate')?.addEventListener('click', () => {
      renderCalibrationModal();
      document.getElementById('calib-modal')?.classList.remove('hidden');
    });
    document.getElementById('btn-calib-close')?.addEventListener('click', () => {
      document.getElementById('calib-modal')?.classList.add('hidden');
    });
    document.getElementById('btn-calib-modal')?.addEventListener('click', () => {
      renderCalibrationModal();
      document.getElementById('calib-modal')?.classList.remove('hidden');
    });
    document.getElementById('btn-calib-pick-mode')?.addEventListener('click', () => {
      document.getElementById('calib-modal')?.classList.add('hidden');
      setCalibrationMode(true);
    });
    document.getElementById('btn-calib-cancel')?.addEventListener('click', () => {
      setCalibrationMode(false);
    });
    document.getElementById('btn-calib-clear')?.addEventListener('click', () => {
      state.calibPoints = [];
      renderCalibrationPins();
      renderCalibrationModal();
      updateCalibrationStepHint();
    });
    document.getElementById('btn-calib-submit')?.addEventListener('click', submitCalibration);

    // Catalog tabs, subcategory filter, search & smooth infinite scroll
    document.querySelectorAll('#catalog-tabs .tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('#catalog-tabs .tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        state.activeTab = tab.getAttribute('data-tab') || 'collectibles';
        state.subcatFilter = 'all';
        saveFilters();
        updateCatalogSubcatDropdown();
        renderCatalogTable(true);
      });
    });

    document.getElementById('catalog-subcat-filter')?.addEventListener('change', (e) => {
      state.subcatFilter = e.target.value || 'all';
      saveFilters();
      renderCatalogTable(true);
    });

    document.getElementById('catalog-search')?.addEventListener('input', (e) => {
      state.searchQuery = e.target.value || '';
      saveFilters();
      renderCatalogTable(true);
    });

    document.getElementById('catalog-status-filter')?.addEventListener('change', (e) => {
      state.statusFilter = e.target.value || 'all';
      saveFilters();
      renderCatalogTable(true);
    });

    const tableWrap = document.querySelector('.catalog-table-wrap');
    if (tableWrap) {
      tableWrap.addEventListener('scroll', () => {
        if (tableWrap.scrollTop + tableWrap.clientHeight >= tableWrap.scrollHeight - 180) {
          const total = (state.catalog[state.activeTab] || []).length;
          if ((state.renderedRowsLimit || 300) < total) {
            state.renderedRowsLimit = (state.renderedRowsLimit || 300) + 400;
            renderCatalogTable(false);
          }
        }
      });
    }

    // Export / Import JSON
    document.getElementById('btn-export')?.addEventListener('click', async () => {
      const data = await window.VodkaDB.exportAllData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gta6-vodka-progress-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(window.LootI18n?.t('progress_exported', 'Progress exported to JSON') || 'Progress exported to JSON');
    });

    document.getElementById('file-import')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        const records = await window.VodkaDB.importAllData(json);
        state.backupKeys = await window.VodkaDB.getMeta('unnamed:' + window.VodkaDB.getActiveProfileId());
        state.progressMap.clear();
        for (const r of records) {
          if (!isLegacyWeaponMark(r)) state.progressMap.set(r.itemKey, r);
        }
        if (state.lastServerProgress) state.restoreSnapshot(state.lastServerProgress);
        if (json.calibration) applyCalibrationState(json.calibration);
        updateTabCounts();
        renderThresholdsAndOverall();
        renderCatalogTable();
        showToast(window.LootI18n?.t('progress_imported', 'Imported {count} progress records', { count: records.length }) || `Imported ${records.length} progress records`);
      } catch (err) {
        showToast(window.LootI18n?.t('import_failed', 'Import failed: {error}', { error: err.message }) || `Import failed: ${err.message}`);
      } finally {
        e.target.value = '';
      }
    });
  }

  // --- Bootstrap ---

  async function boot() {
    if (!localDashboard) {
      for (const id of ['btn-calibrate','btn-waypoint-clear','btn-mock-toggle','btn-vodka-setup','btn-phone-qr']) {
        document.getElementById(id)?.classList.add('hidden');
      }
    }
    bindUiEvents();
    initMap();

    // 1. Load persisted IndexedDB state
    try {
      const savedRecords = await window.VodkaDB.getAllProgress();
      state.backupKeys = await window.VodkaDB.getMeta('unnamed:' + window.VodkaDB.getActiveProfileId());
      let hadLegacyRandomEvents = false;
      for (const r of savedRecords) {
        if (!r || !r.itemKey || isLegacyWeaponMark(r)) continue;
        if (r.source === 'random_event') {
          hadLegacyRandomEvents = true;
          continue;
        }
        state.progressMap.set(r.itemKey, r);
      }
      if (hadLegacyRandomEvents && typeof window.VodkaDB.clearProgressBySource === 'function') {
        window.VodkaDB.clearProgressBySource('random_event').catch(() => {});
      }
      const savedCal = await window.VodkaDB.getMeta('calibration');
      if (savedCal) applyCalibrationState(savedCal);
    } catch (_err) {
      // non-fatal
    }

    // 2. Fetch backend datasets in parallel (places.json + unique_weapons.json + extra_pois.json + extended meta)
    const [placesData, weaponsData, extraPoisData, markersData, thresholdsData, catalogData, calData, serverProgress, extendedData] = await Promise.all([
      fetchJsonSafe('/api/map/places.json'),
      fetchJsonSafe('/api/map/weapons.json'),
      fetchJsonSafe('/api/map/extra_pois.json'),
      fetchJsonSafe('/api/data/markers'),
      fetchCompletionThresholds(),
      fetchJsonSafe('/api/data/catalog'),
      fetchJsonSafe('/api/calibration'),
      fetchJsonSafe('/api/progress'),
      fetchJsonSafe('/api/data/extended')
    ]);
    const presets = extendedData?.standouts || [];
    const presetByLocation = new Map();
    for (const preset of presets) {
      for (const id of preset.locations) presetByLocation.set(id, preset.id);
    }
    if (extendedData && extendedData.ok) {
      state.extendedData = extendedData;
    }

    // Map Style Switcher (Day / Night)
    document.querySelectorAll('#map-style-switcher [data-map-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const style = btn.getAttribute('data-map-style');
        document.querySelectorAll('#map-style-switcher [data-map-style]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        if (window.LeonidaHDMap) {
          window.LeonidaHDMap.setStyle(style, document.getElementById('map'));
        }
      });
    });

    // Markers: exact gta6map.io 11-section layout with eye toggles & pixel-exact places.json world coords
    const toggleHost = document.getElementById('category-toggles');
    if (placesData && placesData.pts && Array.isArray(placesData.groups)) {
      const catMetaById = new Map();
      for (const c of placesData.cats || []) {
        catMetaById.set(c.id, c);
      }

      const GTA6MAP_SECTIONS = [
        {
          id: 'important',
          title: 'PROPERTIES',
          items: [
            { key: 'safehouses', label: 'Safehouses', catIds: ['safehouses'], icon: 'safehouse', defaultOn: true },
            { key: 'garages', label: 'Garages', catIds: ['garages', 'garages-for-sale'], icon: 'garage', defaultOn: true }
          ]
        },
        {
          id: 'missions',
          title: 'MISSIONS',
          items: [
            { key: 'side-missions', label: 'Side missions', catIds: ['side-missions'], icon: 'side_mission', defaultOn: true },
            { key: 'encounters', label: 'Random events', catIds: ['encounters'], icon: 'random_event', defaultOn: true },
            { key: 'contacts', label: 'Contacts', catIds: ['contacts'], icon: 'contact' },
            { key: 'easter-eggs', label: 'Easter eggs', catIds: ['easter-eggs'], icon: 'easter_egg' },
            { key: 'vice-city-portals', label: 'Vice City Portals', catIds: ['vice-city-portals'], icon: 'portal' }
          ]
        },
        {
          id: 'robberies',
          title: 'ROBBERIES',
          items: [
            { key: 'jewelry', label: "Smash 'n' Grabs", catIds: ['jewelry'], icon: 'smash_grab', defaultOn: true },
            { key: 'atms', label: 'ATMs', catIds: ['atms', 'atm-towables'], icon: 'atm' },
            { key: 'payday-loans', label: 'Payday loans', catIds: ['payday-loans'], icon: 'payday' },
            { key: 'banks', label: 'Banks', catIds: ['banks'], icon: 'bank', defaultOn: true },
            { key: 'big-banks', label: 'Big banks', catIds: ['big-banks'], icon: 'big_bank', defaultOn: true },
            { key: 'operations', label: 'Illegal operations', catIds: ['operations'], icon: 'gang_operation', defaultOn: true },
            { key: 'labs', label: 'Kitty Litter Labs', catIds: ['labs'], icon: 'kitty_lab' },
            { key: 'pawn-shops', label: 'Fences', catIds: ['pawn-shops'], icon: 'fence' },
            { key: 'safes', label: 'Safes', catIds: ['safes', 'keypad-doors'], icon: 'safe' }
          ]
        },
        {
          id: 'activities',
          title: 'ACTIVITIES',
          items: [
            { key: 'fishing', label: 'Fishing spots', catIds: ['fishing'], icon: 'fishing', defaultOn: true },
            { key: 'hunting', label: 'Hunting', catIds: ['hunting'], icon: 'hunting', defaultOn: true },
            { key: 'golf', label: 'Golf', catIds: ['golf', 'minigolf'], icon: 'golf', defaultOn: true },
            { key: 'hoops', label: 'Basketball hoops', catIds: ['hoops'], icon: 'hoops' },
            { key: 'pool', label: 'Pool tables', catIds: ['pool'], icon: 'pool' },
            { key: 'races', label: 'Races', catIds: ['races'], icon: 'race', defaultOn: true },
            { key: 'shooting-ranges', label: 'Shooting ranges', catIds: ['shooting-ranges'], icon: 'shooting' },
            { key: 'arcade', label: 'Arcade machines', catIds: ['arcade'], icon: 'arcade' },
            { key: 'drone-races', label: 'Drone races', catIds: ['drone-races'], icon: 'drone' },
            { key: 'gang-compounds', label: 'Gang compounds', catIds: ['gang-compounds'], icon: 'gang_compound', defaultOn: true },
            { key: 'gyms', label: 'Gyms', catIds: ['gyms'], icon: 'gym' },
            { key: 'clubs', label: 'Nightclubs', catIds: ['clubs'], icon: 'nightclub', defaultOn: true },
            { key: 'car-meets', label: 'Car meets', catIds: ['car-meets'], icon: 'car_meet' },
            { key: 'meditations', label: 'Meditation spots', catIds: ['meditations'], icon: 'meditation' }
          ]
        },
        {
          id: 'stunts',
          title: 'STUNTS',
          items: [
            { key: 'stunt-jumps', label: 'Stunt jumps', catIds: ['stunt-jumps'], icon: 'stunt_jump', defaultOn: true },
            { key: 'under-bridges', label: 'Under the bridges', catIds: ['under-bridges'], icon: 'under_bridge' },
            { key: 'knife-flights', label: 'Knife flights', catIds: ['knife-flights'], icon: 'knife_flight' },
            { key: 'base-jumps', label: 'BASE jumps', catIds: ['base-jumps'], icon: 'base_jump' },
            { key: 'parachuting', label: 'Parachuting', catIds: ['parachuting'], icon: 'base_jump' }
          ]
        },
        {
          id: 'collectibles',
          title: 'COLLECTIBLES',
          items: [
            { key: 'landmarks', label: 'WAiNK landmarks', catIds: ['landmarks'], icon: 'waink_landmark', defaultOn: true },
            { key: 'sculptures', label: 'WAiNK sculptures', catIds: ['sculptures'], icon: 'waink_sculpture' },
            { key: 'curiosities', label: 'WAiNK curiosities', catIds: ['curiosities'], icon: 'waink_curiosity' },
            { key: 'billboards', label: 'Peewees billboards', catIds: ['billboards'], icon: 'waink_landmark' },
            { key: 'no-flusher', label: 'No Flusher tags', catIds: ['no-flusher'], icon: 'waink_landmark' },
            { key: 'book-swaps', label: 'Book swaps', catIds: ['book-swaps'], icon: 'book_swap' },
            { key: 'reading', label: 'Magazines', catIds: ['reading'], icon: 'magazine' },
            { key: 'playlists', label: 'Unique playlists', catIds: ['playlists'], icon: 'playlist' },
            { key: 'murals', label: 'Murals', catIds: ['murals'], icon: 'mural' },
            { key: 'meteorites', label: 'Meteorites', catIds: ['meteorites'], icon: 'meteorite' },
            { key: 'flamingos', label: 'Cocaine Flamingos', catIds: ['flamingos'], icon: 'flamingo', defaultOn: true },
            { key: 'street-art', label: 'Ahol street art', catIds: ['street-art'], icon: 'street_art' },
            { key: 'effigies', label: "Skunk Ape Effigies (Kirk's)", catIds: ['effigies'], icon: 'effigy' },
            { key: 'kenton', label: "Kenton's treasures", catIds: ['kenton'], icon: 'kenton' },
            { key: 'treasures', label: 'Treasures & Stashes', catIds: ['treasures'], icon: 'kenton' },
            { key: 'underwater', label: 'Underwater discoveries', catIds: ['underwater'], icon: 'underwater' },
            { key: 'watches', label: 'Luxury watches', catIds: ['watches'], icon: 'watch' },
            { key: 'doubloons', label: 'Doubloons', catIds: ['doubloons'], icon: 'loot_box' },
            { key: 'yellow-loot-boxes', label: 'Yellow loot boxes', catIds: ['yellow-loot-boxes'], icon: 'loot_box' },
            { key: 'scoops', label: 'Scoop containers', catIds: ['scoops'], icon: 'scoop' },
            { key: 'hidden-packages', label: 'Hidden packages', catIds: ['hidden-packages'], icon: 'hidden_pkg' },
            { key: 'clothing-pickups', label: 'Clothing pickups', catIds: ['clothing-pickups'], icon: 'clothing_pickup' },
            { key: 'bottles', label: 'Message in a bottle', catIds: ['bottles'], icon: 'bottle' },
            { key: 'style-magazines', label: 'Style magazines', catIds: ['style-magazines', 'tattoo-magazines'], icon: 'style_mag' },
            { key: 'new-discoveries', label: 'New upstream discoveries', catIds: ['new-discoveries'], icon: 'waink_curiosity' }
          ]
        },
        {
          id: 'cards',
          title: 'COLLECTIBLE CARDS',
          dynamicCardSets: true,
          items: []
        },
        {
          id: 'standout-vehicles',
          title: 'STANDOUT VEHICLES',
          dynamicStandoutClasses: true,
          items: []
        },
        {
          id: 'vehicles',
          title: 'VEHICLES',
          items: [
            { key: 'randy-wishlist', label: "Randy's Wish List", catIds: ['randy-wishlist'], icon: 'randy_car', defaultOn: true },
            { key: 'moses-vehicles', label: 'Vehicles for Moses', catIds: ['moses-vehicles'], icon: 'moses_car', defaultOn: true },
            { key: 'wyman', label: 'Find cars for Wyman', catIds: ['wyman'], icon: 'wyman_car', defaultOn: true },
            { key: 'mod-shops', label: 'Vehicle mod shops', catIds: ['mod-shops'], icon: 'mod_shop' },
            { key: 'pay-n-spray', label: "Pay 'n' Sprays", catIds: ['pay-n-spray'], icon: 'pay_n_spray' },
            { key: 'gas-stations', label: 'Gas stations', catIds: ['gas-stations'], icon: 'gas_station' },
            { key: 'fuel-pumps', label: 'Fuel pumps', catIds: ['fuel-pumps'], icon: 'gas_station' },
            { key: 'car-washes', label: 'Car washes', catIds: ['car-washes'], icon: 'car_wash' },
            { key: 'chargers', label: 'Electric chargers', catIds: ['chargers'], icon: 'ev_charger' },
            { key: 'bus-stops', label: 'Bus stops', catIds: ['bus-stops'], icon: 'bus_stop' },
            { key: 'trains', label: 'Train stations', catIds: ['trains'], icon: 'train' },
            { key: 'ferries', label: 'Ferry terminals', catIds: ['ferries'], icon: 'ferry' },
            { key: 'airports', label: 'Airports & airfields', catIds: ['airports'], icon: 'airport' },
            { key: 'helipads', label: 'Helipads', catIds: ['helipads'], icon: 'helipad' },
            { key: 'car-dealerships', label: 'Car dealerships', catIds: ['car-dealerships'], icon: 'dealership' },
            { key: 'rentals', label: 'Rental vehicles', catIds: ['rentals'], icon: 'rental' },
            { key: 'vehicle-spawns', label: 'Vehicle spawns', catIds: ['vehicle-spawns'], icon: 'v_spawn' }
          ]
        },
        {
          id: 'weapons',
          title: 'WEAPONS',
          items: [
            { key: 'unique-weapons', label: 'Unique weapons', catIds: ['unique-weapons'], icon: 'unique_weapon', defaultOn: true },
            { key: 'weapon-pickups', label: 'Weapon pickups', catIds: ['weapon-pickups'], icon: 'weapon_pickup' },
            { key: 'armor-spawns', label: 'Body armor', catIds: ['armor-spawns'], icon: 'armor' },
            { key: 'gun-stores', label: 'Ammu-Nation / Gun stores', catIds: ['gun-stores'], icon: 'weapon', defaultOn: true }
          ]
        },
        {
          id: 'style',
          title: 'STYLE',
          items: [
            { key: 'clothes', label: 'Clothing', catIds: ['clothes'], icon: 'clothes' },
            { key: 'footwear', label: 'Footwear', catIds: ['footwear'], icon: 'footwear' },
            { key: 'hair', label: 'Hair & beauty', catIds: ['hair'], icon: 'hair' },
            { key: 'tattoos', label: 'Tattoo parlors', catIds: ['tattoos'], icon: 'tattoo' },
            { key: 'electronics', label: 'Electronics', catIds: ['electronics'], icon: 'electronics' }
          ]
        },
        {
          id: 'food',
          title: 'FOOD & DRINK',
          items: [
            { key: 'convenience', label: 'Convenience stores', catIds: ['convenience'], icon: 'convenience' },
            { key: 'fast-food', label: 'Fast food', catIds: ['fast-food'], icon: 'fast_food' },
            { key: 'cafes', label: 'Cafes & takeout', catIds: ['cafes'], icon: 'cafe' },
            { key: 'liquor', label: 'Liquor stores', catIds: ['liquor'], icon: 'liquor' },
            { key: 'bars', label: 'Bars', catIds: ['bars'], icon: 'bar' },
            { key: 'street-food', label: 'Street food', catIds: ['street-food'], icon: 'street_food' }
          ]
        },
        {
          id: 'local-places',
          title: 'LOCAL PLACES',
          items: [
            { key: 'marinas', label: 'Marinas', catIds: ['marinas'], icon: 'marina' },
            { key: 'parking-garages', label: 'Parking garages', catIds: ['parking-garages'], icon: 'parking' },
            { key: 'cinemas', label: 'Cinemas', catIds: ['cinemas'], icon: 'cinema' },
            { key: 'cities-towns', label: 'Cities & towns', catIds: ['cities-towns'], icon: 'city_town' },
            { key: 'fire-stations', label: 'Fire stations', catIds: ['fire-stations'], icon: 'fire_station' },
            { key: 'hospitals', label: 'Hospitals', catIds: ['hospitals'], icon: 'hospital' },
            { key: 'local-landmarks', label: 'Landmarks', catIds: ['local-landmarks'], icon: 'local_landmark' },
            { key: 'police-stations', label: 'Police stations', catIds: ['police-stations'], icon: 'police_station' }
          ]
        }
      ];

      const catIdToItemSpec = new Map();
      for (const sec of GTA6MAP_SECTIONS) {
        for (const item of sec.items) {
          for (const cid of item.catIds) {
            catIdToItemSpec.set(cid, { sec, item });
          }
        }
      }

      const parsedMarkers = [];
      const subcatTotals = new Map();
      const cardSetsSeen = new Map();
      const standoutClassesSeen = new Map();
      const activeSubcats = new Set();

      for (const sec of GTA6MAP_SECTIONS) {
        for (const item of sec.items) {
          if (item.defaultOn) activeSubcats.add(item.key);
        }
      }

      const getAt = (col, idx) => (col && col[idx] !== undefined && col[idx] !== null ? String(col[idx]) : '');

      // Any category the updater took from fbritoferreira/gta6 (more complete) replaces the places.json bucket
      const replacedByExtras = new Set(Array.isArray(extraPoisData) && extraPoisData.length ? ['standouts', 'jewelry'] : []);
      if (Array.isArray(extraPoisData)) {
        for (const ep of extraPoisData) if (ep && ep.replacesPlaces && ep.subcat) replacedByExtras.add(ep.subcat);
      }

      for (const [catId, bucket] of Object.entries(placesData.pts)) {
        if (replacedByExtras.has(catId)) continue;
        if (!bucket || !Array.isArray(bucket.p)) continue;
        const meta = catMetaById.get(catId) || { name: catId, group: 'waink', desc: '' };
        const coords = bucket.p;
        const ids = bucket.id || null;
        const titles = bucket.t || null;
        const subs = bucket.s || null;
        const hashes = bucket.h || null;
        const keys = bucket.k || null;
        const count = Math.floor(coords.length / 3);

        for (let i = 0; i < count; i += 1) {
          const wx = coords[i * 3];
          const wy = coords[i * 3 + 1];
          const wz = coords[i * 3 + 2];

          const rawId = getAt(ids, i);
          const rawTitle = getAt(titles, i);
          const rawSub = getAt(subs, i);
          const rawHash = getAt(hashes, i);
          const rawKey = getAt(keys, i);

          let subcatKey = catId;
          let sectionTitle = (meta.group || 'COLLECTIBLES').toUpperCase();
          let catLabel = meta.name;

          if (catId === 'cards') {
            const setName = rawSub || 'Collectible cards';
            subcatKey = `cardset:${setName}`;
            sectionTitle = 'COLLECTIBLE CARDS';
            catLabel = `${setName} cards`;
            if (!cardSetsSeen.has(subcatKey)) {
              cardSetsSeen.set(subcatKey, { key: subcatKey, label: catLabel, icon: 'card' });
            }
          } else if (catIdToItemSpec.has(catId)) {
            const mapped = catIdToItemSpec.get(catId);
            subcatKey = mapped.item.key;
            sectionTitle = mapped.sec.title;
            catLabel = mapped.item.label;
          }

          subcatTotals.set(subcatKey, (subcatTotals.get(subcatKey) || 0) + 1);
          const title = rawTitle || rawSub || `${catLabel} #${i + 1}`;
          const subtitle = rawTitle && rawSub ? rawSub : '';

          let gameHash = '';
          if ((catId === 'stunt-jumps' || catId === 'under-bridges' || catId === 'knife-flights') && rawKey !== '') {
            gameHash = normalizeHash(rawKey);
          } else if (catId === 'hoops' && rawKey !== '') {
            gameHash = joaat32Hex(`basketballhoop${rawKey}`);
          } else if (catId === 'doubloons' && rawKey !== '') {
            gameHash = joaat32Hex(`golddoubloonlocation${rawKey.padStart(3, '0')}`);
          } else if (catId === 'watches' && title) {
            const lowerTitle = title.toLowerCase();
            const match = HIDEOUT_WATCH_BY_KEYWORD.find(([kw]) => lowerTitle.includes(kw));
            if (match) gameHash = joaat32Hex(`watch${match[1]}`);
          }

          parsedMarkers.push({
            id: rawId || `${catId}_${i}`,
            name: title,
            subtitle,
            desc: rawHash || meta.desc || '',
            gameHash,
            category: meta.group || 'collectibles',
            sectionTitle,
            catId,
            subcatKey,
            catName: catLabel,
            region: '',
            wx,
            wy,
            wz,
            x: (wx - LAND_WORLD.xMin) / (LAND_WORLD.xMax - LAND_WORLD.xMin),
            y: (LAND_WORLD.yMax - wy) / (LAND_WORLD.yMax - LAND_WORLD.yMin)
          });
        }
      }

      const extUniqueWeaps = (state.extendedData && state.extendedData.weapons && Array.isArray(state.extendedData.weapons.unique))
        ? state.extendedData.weapons.unique
        : [];
      const extStdWeaps = (state.extendedData && state.extendedData.weapons && Array.isArray(state.extendedData.weapons.standard))
        ? state.extendedData.weapons.standard
        : [];
      const extUniqueByHash = new Map();
      for (const uw of extUniqueWeaps) {
        const h = normalizeHash(uw.id);
        if (h) extUniqueByHash.set(h, uw);
      }

      if (Array.isArray(weaponsData)) {
        const weaponCatalog = [];
        const seenWeaponKeys = new Set();
        for (const w of weaponsData) {
          if (!Number.isFinite(w.wx) || !Number.isFinite(w.wy)) continue;
          const subKey = w.isUnique ? 'unique-weapons' : 'weapon-pickups';
          const catLabel = w.isUnique ? 'Unique weapons' : 'Weapon pickups';
          subcatTotals.set(subKey, (subcatTotals.get(subKey) || 0) + 1);
          const weaponMarker = {
            id: w.id || `${subKey}_${parsedMarkers.length}`,
            name: w.name || catLabel,
            subtitle: w.region || '',
            desc: w.description || '',
            screenshotUrl: w.screenshotUrl || '',
            gameHash: w.kitHash || '',
            category: 'weapons',
            sectionTitle: 'WEAPONS',
            catId: subKey,
            subcatKey: subKey,
            catName: catLabel,
            region: w.region || '',
            wx: w.wx,
            wy: w.wy,
            wz: null,
            x: (w.wx - LAND_WORLD.xMin) / (LAND_WORLD.xMax - LAND_WORLD.xMin),
            y: (LAND_WORLD.yMax - w.wy) / (LAND_WORLD.yMax - LAND_WORLD.yMin)
          };
          parsedMarkers.push(weaponMarker);
          if (w.isUnique) {
            const hNorm = normalizeHash(w.kitHash || '') || normalizeHash(w.id || w.name) || `uw_${w.id}`;
            const extMatch = extUniqueByHash.get(hNorm);
            const wCls = (extMatch && extMatch.weaponClass) || 'Unique Variants';
            seenWeaponKeys.add(hNorm);
            if (w.name) seenWeaponKeys.add(w.name.toLowerCase());
            weaponCatalog.push({
              category: 'weapons',
              hash: hNorm,
              rawName: w.name,
              name: w.name || 'Unique Weapon',
              sub: `Unique • ${wCls}`,
              wx: w.wx,
              wy: w.wy,
              markerSubcat: 'unique-weapons',
              markerRef: weaponMarker,
              countsFor100: false
            });
          }
        }
        // Complete all 130 unique weapon variants (including mission/gang rewards without map coords)
        for (const uw of extUniqueWeaps) {
          const hNorm = normalizeHash(uw.id);
          const lblLower = String(uw.label || uw.name || '').toLowerCase();
          if ((hNorm && seenWeaponKeys.has(hNorm)) || (lblLower && seenWeaponKeys.has(lblLower))) continue;
          if (hNorm) seenWeaponKeys.add(hNorm);
          weaponCatalog.push({
            category: 'weapons',
            hash: hNorm || uw.id,
            rawName: uw.name,
            name: uw.label || uw.name,
            sub: `Unique • ${uw.weaponClass || 'Unique Variants'}`,
            countsFor100: false
          });
        }
        // Include Standard Issue weapons (counted toward 50/66 in 100% completion)
        for (const sw of extStdWeaps) {
          const hNorm = normalizeHash(sw.id);
          if (!hNorm || seenWeaponKeys.has(hNorm)) continue;
          seenWeaponKeys.add(hNorm);
          weaponCatalog.push({
            category: 'weapons',
            hash: hNorm,
            rawName: sw.name,
            name: sw.label || sw.name,
            sub: `Standard • ${sw.weaponClass || 'Standard Issue'}`,
            isStandardWeapon: true,
            countsFor100: true
          });
        }
        state.catalog.weapons = weaponCatalog;
      }

      if (Array.isArray(extraPoisData)) {
        const mappedPresets = new Set();
        for (const ep of extraPoisData) {
          if (!Number.isFinite(ep.wx) || !Number.isFinite(ep.wy)) continue;
          let subKey = ep.subcat;
          let catLabel = ep.catName || subKey;
          if (ep.subcat === 'standouts') {
            const vCls = ep.vehicleClass || 'Other Standouts';
            subKey = `standout:${vCls}`;
            catLabel = window.LootI18n?.t('standout_vehicle_class', `Veículos especiais • ${vCls}`, {class:vCls}) || `Veículos especiais • ${vCls}`;
            if (!standoutClassesSeen.has(subKey)) {
              standoutClassesSeen.set(subKey, { key: subKey, label: vCls, icon: 'standout_car' });
              activeSubcats.add(subKey);
            }
          }
          const preset = ep.subcat === 'standouts' ? presetByLocation.get(ep.id) : null;
          const alternate = !!preset && mappedPresets.has(preset);
          if (!alternate) subcatTotals.set(subKey, (subcatTotals.get(subKey) || 0) + 1);
          if (preset) mappedPresets.add(preset);
          parsedMarkers.push({
            alternate,
            id: ep.id || `${subKey}_${parsedMarkers.length}`,
            name: ep.name || catLabel,
            subtitle: ep.region || '',
            desc: ep.desc || '',
            screenshotUrl: ep.screenshotUrl || '',
            gameHash: preset || '',
            category: ep.subcat && ep.subcat.startsWith('cardset:') ? 'collectibles' : ep.section.toLowerCase(),
            sectionTitle: ep.section,
            catId: ep.subcat || subKey,
            subcatKey: subKey,
            catName: catLabel,
            vehicleClass: ep.vehicleClass || '',
            region: ep.region || '',
            wx: ep.wx,
            wy: ep.wy,
            wz: null,
            x: (ep.wx - LAND_WORLD.xMin) / (LAND_WORLD.xMax - LAND_WORLD.xMin),
            y: (LAND_WORLD.yMax - ep.wy) / (LAND_WORLD.yMax - LAND_WORLD.yMin)
          });
        }
      }

      // Attach mapped basketballhoopN hashes from placesData.pts.hoops onto extra_pois hoops by nearest coordinates
      if (placesData && placesData.pts && placesData.pts.hoops && placesData.pts.hoops.k && Array.isArray(placesData.pts.hoops.p)) {
        const hp = placesData.pts.hoops;
        const hoopMarkers = parsedMarkers.filter((m) => m.subcatKey === 'hoops' && Number.isFinite(m.wx) && Number.isFinite(m.wy));
        for (const [idxStr, rawKey] of Object.entries(hp.k)) {
          const i = Number(idxStr);
          if (!Number.isInteger(i) || i * 3 + 1 >= hp.p.length) continue;
          const px = hp.p[i * 3];
          const py = hp.p[i * 3 + 1];
          let best = null;
          let bestD = 60;
          for (const hm of hoopMarkers) {
            if (hm.gameHash) continue;
            const d = Math.hypot(hm.wx - px, hm.wy - py);
            if (d < bestD) {
              bestD = d;
              best = hm;
            }
          }
          if (best) {
            best.gameHash = joaat32Hex(`basketballhoop${String(rawKey)}`);
          }
        }
      }

      const cardsSection = GTA6MAP_SECTIONS.find((s) => s.dynamicCardSets);
      if (cardsSection) {
        cardsSection.items = Array.from(cardSetsSeen.values()).sort((a, b) => a.label.localeCompare(b.label));
      }
      const standoutSection = GTA6MAP_SECTIONS.find((s) => s.dynamicStandoutClasses);
      if (standoutSection) {
        standoutSection.items = Array.from(standoutClassesSeen.values()).sort((a, b) => a.label.localeCompare(b.label));
      }

      state.markers = parsedMarkers;
      state.defaultSubcats = new Set(activeSubcats);
      state.activeSubcats = activeSubcats;
      state.allSubcatKeys = new Set(subcatTotals.keys());

      const mapCatalogSubToSubcatKey = (cat, sub) => {
        const s = String(sub || '').toLowerCase();
        if (/^card:\s*/i.test(String(sub || ''))) {
          return `cardset:${String(sub).replace(/^card:\s*/i, '').trim()}`;
        }
        if (cat === 'vehicles') {
          const m = String(sub || '').match(/^Standout\s*•\s*(.+)/i);
          return m ? `standout:${m[1].trim()}` : '';
        }
        if (cat === 'weapons') return /^Unique\s*•/i.test(String(sub || '')) ? 'unique-weapons' : '';
        if (cat === 'gang_operations') return 'operations';
        if (cat === 'robberies') {
          if (s.includes('jewelry') || s.includes('smash')) return 'jewelry';
          if (s.includes('payday')) return 'payday-loans';
          if (s.includes('bank') || s.includes('fleeca') || s.includes('shorefront')) return 'banks';
          return 'convenience';
        }
        if (s.includes('wyman')) return 'wyman';
        if (s.includes('flamingo')) return 'flamingos';
        if (s.includes('street art') || s.includes('ahol')) return 'street-art';
        if (s.includes('watch') || s.includes('crowex')) return 'watches';
        if (s.includes('meteor')) return 'meteorites';
        if (s.includes('doubloon') || s.includes('loot')) return 'doubloons';
        if (s.includes('scoop')) return 'scoops';
        if (s.includes('book swap')) return 'book-swaps';
        if (s.includes('style')) return 'style-magazines';
        if (s.includes('mag') || s.includes('book') || s.includes('comic')) return 'reading';
        if (s.includes('mural')) return 'murals';
        if (s.includes('kenton')) return 'kenton';
        if (s.includes('underwater')) return 'underwater';
        if (s.includes('playlist')) return 'playlists';
        if (s.includes('landmark')) return 'landmarks';
        if (s.includes('sculpture')) return 'sculptures';
        if (s.includes('curiosit')) return 'curiosities';
        return '';
      };

      const renderGta6Sidebar = () => {
        if (!toggleHost) return;
        const foundBySubcat = new Map();
        for (const m of state.markers) {
          if (!m.alternate && isMarkerFound(m)) {
            foundBySubcat.set(m.subcatKey, (foundBySubcat.get(m.subcatKey) || 0) + 1);
          }
        }
        // Also merge live synced catalog counts (collectibles, vehicles, weapons, gang_operations, robberies)
        const catalogFoundBySubcat = new Map();
        for (const tabKey of ['collectibles', 'vehicles', 'weapons', 'gang_operations', 'robberies']) {
          for (const it of state.catalog[tabKey] || []) {
            if (!isItemCollected(it.category, it.hash)) continue;
            const sk = mapCatalogSubToSubcatKey(it.category, it.sub);
            if (sk) {
              catalogFoundBySubcat.set(sk, (catalogFoundBySubcat.get(sk) || 0) + 1);
            }
          }
        }
        for (const [sk, cnt] of catalogFoundBySubcat.entries()) {
          if (cnt > (foundBySubcat.get(sk) || 0)) {
            foundBySubcat.set(sk, cnt);
          }
        }

        const eyeSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`;

        toggleHost.innerHTML = GTA6MAP_SECTIONS.map((sec) => {
          const visibleItems = sec.items.filter((it) => (subcatTotals.get(it.key) || 0) > 0);
          if (!visibleItems.length) return '';
          const anyOn = visibleItems.some((it) => state.activeSubcats.has(it.key));
          const rowsHtml = visibleItems
            .map((it) => {
              const total = subcatTotals.get(it.key) || 0;
              const found = foundBySubcat.get(it.key) || 0;
              const isOn = state.activeSubcats.has(it.key);
              const iconSvg = window.GTA6Icons ? window.GTA6Icons.getIconSvg(it.icon) : '';
              return (
                `<button type="button" class="g6-subcat-pill${isOn ? ' is-active' : ''}" data-subcat="${escapeHtml(it.key)}">` +
                `  <span class="g6-subcat-icon">${iconSvg}</span>` +
                `  <span class="g6-subcat-label">${escapeHtml(translateMapCategory(it.key, it.label))}</span>` +
                `  <span class="g6-subcat-count">${found}/${total}</span>` +
                `</button>`
              );
            })
            .join('');

          return (
            `<div class="g6-section" data-sec="${escapeHtml(sec.id)}">` +
            `  <div class="g6-sec-header">` +
            `    <button type="button" class="g6-sec-toggle" data-sec-collapse="${escapeHtml(sec.id)}"><span class="g6-chevron">▾</span> ${escapeHtml(translateMapSection(sec.title))}</button>` +
            `    <button type="button" class="g6-eye-btn${anyOn ? ' is-on' : ''}" data-sec-eye="${escapeHtml(sec.id)}" title="${escapeHtml(window.LootI18n?.t('show_hide_all', 'Show/Hide all') || 'Show/Hide all')} ${escapeHtml(translateMapSection(sec.title))}">${eyeSvg}</button>` +
            `  </div>` +
            `  <div class="g6-sec-items">${rowsHtml}</div>` +
            `</div>`
          );
        }).join('');

        toggleHost.querySelectorAll('[data-subcat]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const key = btn.getAttribute('data-subcat');
            if (state.activeSubcats.has(key)) state.activeSubcats.delete(key);
            else state.activeSubcats.add(key);
            saveFilters(true);
            renderGta6Sidebar();
            renderMarkers();
          });
        });

        toggleHost.querySelectorAll('[data-sec-eye]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const secId = btn.getAttribute('data-sec-eye');
            const sec = GTA6MAP_SECTIONS.find((s) => s.id === secId);
            if (!sec) return;
            const keys = sec.items.map((it) => it.key).filter((k) => (subcatTotals.get(k) || 0) > 0);
            const anyOn = keys.some((k) => state.activeSubcats.has(k));
            for (const k of keys) {
              if (anyOn) state.activeSubcats.delete(k);
              else state.activeSubcats.add(k);
            }
            saveFilters(true);
            renderGta6Sidebar();
            renderMarkers();
          });
        });

        toggleHost.querySelectorAll('[data-sec-collapse]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const secEl = btn.closest('.g6-section');
            if (secEl) secEl.classList.toggle('is-collapsed');
          });
        });
      };

      state.refreshSidebarCounts = renderGta6Sidebar;
      renderGta6Sidebar();
    } else {
      const rawMarkers = Array.isArray(markersData) ? markersData : markersData?.markers || [];
      state.markers = rawMarkers;
    }
    renderMarkers();

    // Thresholds
    state.thresholds = Array.isArray(thresholdsData) ? thresholdsData : thresholdsData?.thresholds || [];

    // Catalog
    if (catalogData) {
      normalizeCatalogResponse(catalogData);
    }

    const syncExtendedCompendiumProgress = (ep) => {
      if (!ep || typeof ep !== 'object') return;
      for (const [arrKey, catName] of [
        ['weapons', 'weapons'],
        ['vehicles', 'vehicles'],
        ['standouts', 'vehicles']
      ]) {
        const list = Array.isArray(ep[arrKey]) ? ep[arrKey] : [];
        for (const rawId of list) {
          const h = normalizeHash(rawId);
          if (!h) continue;
          const ik = makeItemKey(catName, h);
          if (!state.progressMap.has(ik)) {
            state.progressMap.set(ik, {
              itemKey: ik,
              category: catName,
              item_hash: h,
              item_name: rawId,
              collected: true,
              source: 'save_parser',
              updatedAt: Date.now()
            });
          }
        }
      }
    };
    state.syncExtendedCompendiumProgress = syncExtendedCompendiumProgress;

    const applyServerProgress = (sp, opts = { persist: true }) => {
      if (!sp) return;
      state.lastServerProgress = sp;
      state.slotId = sp.slotId || null;
      for (const [key, item] of state.progressMap) {
        if (item.source === 'manual' || item.source === 'import') continue;
        if (item.source === 'backup' && (!state.gameSync || item.slotId === state.slotId)) continue;
        if (!state.gameSync || item.source === 'save_parser' || item.source === 'server' ||
            (item.slotId || null) !== state.slotId) state.progressMap.delete(key);
      }
      for (const preset of state.extendedData?.standouts || []) {
        const key = makeItemKey('vehicles', preset.id);
        const manual = preset.locations.map(id => state.progressMap.get(makeItemKey('vehicles',id)))
          .filter(row => row?.source === 'manual').sort((a,b) => b.updatedAt - a.updatedAt)[0];
        if (manual && (state.progressMap.get(key)?.updatedAt || 0) <= manual.updatedAt) {
          state.progressMap.set(key, {...manual, itemKey:key, item_hash:preset.id});
        }
      }
      state.extendedProgress = null;
      state.liveChecklist = null;
      state.gangDetails = {};
      state.exploredRegions = null;
      if (!state.gameSync) {
        applyActiveWaypoint(sp.activeWaypoint || null);
        return;
      }
      if (sp.gangDetails && typeof sp.gangDetails === 'object') {
        state.gangDetails = sp.gangDetails;
      }
      if (sp.checklist && typeof sp.checklist === 'object') {
        state.liveChecklist = sp.checklist;
      }
      if (sp.exploredRegions && typeof sp.exploredRegions === 'object') {
        state.exploredRegions = sp.exploredRegions;
      }
      if (sp.extendedProgress && typeof sp.extendedProgress === 'object') {
        state.extendedProgress = sp.extendedProgress;
        syncExtendedCompendiumProgress(sp.extendedProgress);
      }
      if (Number.isFinite(sp.lastTelemetryAt) && sp.lastTelemetryAt > state.lastTelemetryAt) {
        state.lastTelemetryAt = sp.lastTelemetryAt;
      }
      if ('activeWaypoint' in sp) {
        applyActiveWaypoint(sp.activeWaypoint || null);
      }
      if (sp.pluginSync) {
        handlePluginSyncStatus(sp.pluginSync);
      }
      const entries = Array.isArray(sp)
        ? sp
        : Array.isArray(sp.items)
          ? sp.items
          : Object.values(sp);
      mergeItems(entries, opts);
    };

    const mergeItems = (entries, opts = {}) => {
      const toSave = [];
      for (const p of entries) {
        if (!p || typeof p !== 'object' || isLegacyWeaponMark(p)) continue;
        const cat = p.category || 'collectibles';
        const hash = normalizeHash(p.item_hash || p.hash || p.id || p.item_name);
        if (!hash) continue;
        const itemKey = makeItemKey(cat, hash);
        if (!state.progressMap.has(itemKey)) {
          const rec = {
            itemKey,
            category: cat,
            item_hash: hash,
            item_name: p.item_name || p.name || '',
            collected: p.collected !== false,
            source: p.source || 'server',
            slotId: state.slotId,
            pos: p.pos || null,
            updatedAt: p.updatedAt || Date.now()
          };
          state.progressMap.set(itemKey, rec);
          if (rec.source !== 'save_parser') toSave.push(rec);
        }
      }
      if (toSave.length && opts.persist !== false) {
        window.VodkaDB.bulkSetProgress(toSave).catch(() => showToast(window.LootI18n?.t('save_sync_error', 'Could not save synchronized progress') || 'Could not save synchronized progress'));
      }

      // Base vehicles and unique variants require exact IDs for progress.
      for (const p of entries) {
        if (!p || typeof p !== 'object' || p.collected === false || isLegacyWeaponMark(p)) continue;
        const pHash = normalizeHash(p.item_hash || p.hash || '');
        if (state.progressMap.get(makeItemKey(p.category, pHash))?.source === 'manual') continue;
        const pName = String(p.item_name || p.name || '').toLowerCase();
        for (const m of state.markers) {
          const mHash = normalizeHash(m.gameHash || m.id || '');
          const mName = String(m.name || '').toLowerCase();
          const hit =
            (pHash && mHash && pHash === mHash) ||
            (p.category !== 'vehicles' && m.category !== 'weapons' && pName && mName && mName === pName);
          if (hit) {
            const pk = makeItemKey(m.category || 'landmarks', normalizeHash(m.id || m.name));
            if (!state.progressMap.has(pk)) {
              state.progressMap.set(pk, {
                itemKey: pk,
                category: m.category || 'landmarks',
                item_hash: normalizeHash(m.id || m.name),
                item_name: m.name,
                collected: true,
                source: p.source || 'server',
                slotId: state.slotId,
                updatedAt: Date.now()
              });
            }
          }
        }
      }
    };

    state.applySaveItems = items => {
      if (Array.isArray(state.lastServerProgress?.items)) state.lastServerProgress.items.push(...items);
      mergeItems(items);
    };

    state.restoreSnapshot = sp => {
      applyServerProgress(sp);
      updateCatalogSubcatDropdown();
      updateTabCounts();
      renderThresholdsAndOverall();
      renderCatalogTable();
      state.refreshSidebarCounts?.();
      renderMarkers();
      renderExploredRegions();
    };

    window.VodkaDB.currentSlot = () => state.gameSync ? state.slotId : null;
    window.VodkaDB.unnamedKeys = () => state.extendedProgress?.unnamedCollectibles || state.backupKeys || [];
    window.VodkaDB.snapshotProgress = () => {
      const records = new Map(state.progressMap);
      const total = countCollectedInTab('challenges').done;
      if (total) records.set('challenges:total', {itemKey:'challenges:total', category:'challenges',
        item_hash:'total', count:total, source:'save_parser'});
      for (const category of ['animals', 'side_missions', 'trophies', 'challenges']) {
        for (const item of getExtendedTabItems(category) || []) {
          const key = makeItemKey(category, item.hash);
          if (item.isChallengeCategory && item.done) {
            records.set(key, {itemKey:key, category, item_hash:item.hash, item_name:item.name,
              collected:item.autoDone, count:item.done, source:'save_parser'});
          } else if (item.autoDone && !records.has(key)) {
            records.set(key, {itemKey:key, category, item_hash:item.hash, item_name:item.name,
              collected:true, source:'save_parser'});
          }
        }
      }
      return [...records.values()];
    };
    setProfileSync();
    applyServerProgress(serverProgress, { persist: true });

    // Hide Found toggle button
    const hideFoundBtn = document.getElementById('btn-hide-found');
    if (hideFoundBtn) {
      hideFoundBtn.addEventListener('click', () => {
        state.hideFound = !state.hideFound;
        syncMapButtons();
        saveFilters();
        renderMarkers();
      });
    }

    if (calData && (calData.matrix || calData.points)) {
      applyCalibrationState(calData);
    }

    // Base models and exact presets have independent progress keys.
    const existingVehHashes = new Set((state.catalog.vehicles || []).map((v) => normalizeHash(v.hash)).filter(Boolean));
    const baseModels = new Set(state.catalog.vehicles.map(v => v.rawName.toLowerCase()));
    const extVehicles = (state.extendedData && Array.isArray(state.extendedData.vehicles)) ? state.extendedData.vehicles : [];
    for (const ev of extVehicles) {
      const hNorm = normalizeHash(ev.id);
      if (!hNorm || existingVehHashes.has(hNorm) || baseModels.has(String(ev.name).toLowerCase())) continue;
      existingVehHashes.add(hNorm);
      state.catalog.vehicles.push({
        category: 'vehicles',
        hash: hNorm,
        rawName: ev.name || ev.label,
        name: ev.label || ev.name || hNorm,
        sub: `Base • ${ev.vehicleClass || 'Other'}`,
        isBaseVehicle: true,
        countsFor100: true
      });
    }
    const listed = new Set();
    for (const sm of state.markers) {
      if (sm.catId !== 'standouts') continue;
      const hNorm = sm.gameHash || normalizeHash(sm.id || sm.name);
      if (listed.has(hNorm)) continue;
      listed.add(hNorm);
      state.catalog.vehicles.push({
        category: 'vehicles',
        hash: hNorm,
        rawName: sm.name,
        name: sm.name,
        sub: `Standout • ${sm.vehicleClass || 'Other Standouts'}`,
        markerSubcat: sm.subcatKey,
        markerRef: sm,
        wx: sm.wx,
        wy: sm.wy,
        isStandoutVehicle: true,
        countsFor100: false
      });
    }

    // Keep confirmed presets without reliable coordinates searchable but never invent a pin.
    for (const preset of presets) {
      if (listed.has(preset.id)) continue;
      state.catalog.vehicles.push({category:'vehicles', hash:preset.id, name:preset.label,
        sub:`Veículos especiais • ${window.LootI18n?.t('standout_no_confirmed_location', 'Sem local confirmado') || 'Sem local confirmado'}`, isStandoutVehicle:true, countsFor100:false});
    }

    // Link right-hand catalog items to real map coordinates & pin gameHash for bidirectional sync
    const markersBySubcat = new Map();
    const markersByName = new Map();
    const markersById = new Map();
    const markersByGameHash = new Map();
    for (const m of state.markers) {
      if (m.id) markersById.set(m.id, m);
      if (m.gameHash) {
        const gh = normalizeHash(m.gameHash);
        if (gh && !markersByGameHash.has(gh)) markersByGameHash.set(gh, m);
      }
      if (!Number.isFinite(m.wx) || !Number.isFinite(m.wy)) continue;
      const sk = m.subcatKey || m.catId;
      if (!markersBySubcat.has(sk)) markersBySubcat.set(sk, []);
      markersBySubcat.get(sk).push(m);
      const nm = String(m.name || '').trim().toLowerCase();
      if (nm && !markersByName.has(nm)) markersByName.set(nm, m);
    }

    const subcatCursor = new Map();
    const resolveCollectibleSubKey = (sub) => {
      const s = String(sub || '').toLowerCase();
      if (/^card:/i.test(s)) return `cardset:${String(sub).replace(/^card:\s*/i, '').trim()}`;
      if (s.includes('ahol') || s.includes('street art')) return 'street-art';
      if (s.includes('flamingo')) return 'flamingos';
      if (s.includes('meteor')) return 'meteorites';
      if (s.includes('doubloon')) return 'doubloons';
      if (s.includes('kenton')) return 'kenton';
      if (s.includes('watch')) return 'watches';
      if (s.includes('book swap')) return 'book-swaps';
      if (s.includes('style')) return 'style-magazines';
      if (s.includes('mag')) return 'reading';
      if (s.includes('hoop')) return 'hoops';
      if (s.includes('wyman')) return 'wyman';
      if (s.includes('card')) return '__cards__';
      return '';
    };
    const allCardMarkers = state.markers.filter((m) => m.catId === 'cards' && Number.isFinite(m.wx));

    const NUMBERED_EXACT_SUBCATS = new Set(['wyman', 'street-art', 'book-swaps', 'reading', 'style-magazines']);

    for (const tabKey of ['collectibles', 'vehicles', 'gang_operations', 'robberies']) {
      for (const it of state.catalog[tabKey] || []) {
        if (it.isStandoutVehicle) continue;
        const itHash = it.hash ? normalizeHash(it.hash) : '';
        let hit = (it.placeId ? markersById.get(it.placeId) : null) || (itHash ? markersByGameHash.get(itHash) : null) || null;
        let exactMatch = Boolean(hit);
        if (!hit && Number.isFinite(it.wx) && Number.isFinite(it.wy)) {
          if (!it.markerSubcat && it.cardSet) it.markerSubcat = `cardset:${it.cardSet}`;
          continue;
        }
        const n1 = String(it.name || '').trim().toLowerCase();
        const n2 = String(it.rawName || '').trim().toLowerCase();
        if (!hit) {
          hit = markersByName.get(n1) || markersByName.get(n2) || null;
          if (hit && tabKey !== 'vehicles') exactMatch = true;
        }

        if (!hit && tabKey === 'gang_operations') {
          const ops = [...(markersBySubcat.get('operations') || []), ...(markersBySubcat.get('labs') || [])];
          hit = ops.find((m) => m.name.toLowerCase().includes(n1) || n1.includes(m.name.toLowerCase()));
        }
        if (!hit && tabKey === 'robberies') {
          const robs = [
            ...(markersBySubcat.get('banks') || []),
            ...(markersBySubcat.get('big-banks') || []),
            ...(markersBySubcat.get('jewelry') || []),
            ...(markersBySubcat.get('payday-loans') || []),
            ...(markersBySubcat.get('convenience') || []),
            ...(markersBySubcat.get('liquor') || []),
            ...(markersBySubcat.get('fast-food') || [])
          ];
          const baseName = n1.split(' - ')[0].trim();
          hit = robs.find((m) => m.name.toLowerCase().includes(n1) || (baseName.length > 4 && m.name.toLowerCase().includes(baseName)));
        }
        if (!hit && tabKey === 'vehicles') {
          const cars = [
            ...(markersBySubcat.get('standouts') || []),
            ...(markersBySubcat.get('randy-wishlist') || []),
            ...(markersBySubcat.get('moses-vehicles') || []),
            ...(markersBySubcat.get('wyman') || [])
          ];
          const token = n1.replace(/[^a-z0-9 ]/g, '').trim();
          if (token.length >= 4) {
            hit = cars.find((m) => m.name.toLowerCase().includes(token));
          }
        }
        if (!hit && tabKey === 'collectibles') {
          const sk = resolveCollectibleSubKey(it.sub);
          const pool = sk === '__cards__' ? allCardMarkers : markersBySubcat.get(sk) || [];
          if (pool.length > 0) {
            const numMatch = String(it.rawName || it.name || '').match(/(\d+)\s*$/);
            const idx = numMatch
              ? (Math.max(1, parseInt(numMatch[1], 10)) - 1) % pool.length
              : (subcatCursor.get(sk) || 0) % pool.length;
            subcatCursor.set(sk, (subcatCursor.get(sk) || 0) + 1);
            hit = pool[idx];
            if (hit && numMatch && NUMBERED_EXACT_SUBCATS.has(sk)) {
              exactMatch = true;
            }
          }
        }

        if (hit) {
          it.wx = hit.wx;
          it.wy = hit.wy;
          it.markerSubcat = hit.subcatKey || hit.catId;
          it.markerRef = hit;
          // Bind exact hash for cards, exact/numbered collectibles, gang ops, and robberies
          if (exactMatch || it.placeId || tabKey === 'gang_operations' || tabKey === 'robberies') {
            if (!hit.gameHash) hit.gameHash = it.hash;
          }
          // Upgrade generic "Collectible Card #N" to real card name + set
          if (tabKey === 'collectibles' && it.sub === 'Collectible Cards' && hit.name && !/^Collectible cards #/i.test(hit.name)) {
            it.name = hit.subtitle ? `${hit.name} (${hit.subtitle})` : hit.name;
          }
        }
      }
    }

    const existingCollectibles = new Set(state.catalog.collectibles.map(row => row.hash));
    for (const row of state.extendedData?.extraCollectibles || []) {
      if (existingCollectibles.has(row.id)) continue;
      state.catalog.collectibles.push({category:'collectibles', hash:row.id, name:row.label,
        sub:row.group, countsFor100:false});
    }

    // Propagate gameHash matches from initial serverProgress onto linked map pins
    for (const m of state.markers) {
      if (!m.gameHash) continue;
      if (isMarkerFound(m)) {
        const pk = makeItemKey(m.category || 'landmarks', normalizeHash(m.id || m.name));
        if (!state.progressMap.has(pk)) {
          state.progressMap.set(pk, {
            itemKey: pk,
            category: m.category || 'landmarks',
            item_hash: normalizeHash(m.id || m.name),
            item_name: m.name,
            collected: true,
            source: 'server',
            updatedAt: Date.now()
          });
        }
      }
    }

    const applyFilterPreset = (presetKey) => {
      if (!state.activeSubcats || !state.allSubcatKeys) return;
      state.activeSubcats.clear();
      const allKeys = Array.from(state.allSubcatKeys);
      const addAll = (arr) => {
        for (const k of arr) {
          if (state.allSubcatKeys.has(k)) state.activeSubcats.add(k);
        }
      };
      if (presetKey === 'all') {
        addAll(allKeys);
      } else if (presetKey === 'weapons') {
        addAll(['unique-weapons', 'weapon-pickups', 'armor-spawns', 'gun-stores']);
      } else if (presetKey === 'robberies') {
        addAll(['jewelry', 'atms', 'payday-loans', 'banks', 'big-banks', 'operations', 'labs', 'pawn-shops', 'safes']);
      } else if (presetKey === 'stunts') {
        addAll(['stunt-jumps', 'under-bridges', 'knife-flights', 'base-jumps', 'parachuting']);
      } else if (presetKey === 'collectibles') {
        addAll(
          allKeys.filter(
            (k) =>
              k.startsWith('cardset:') ||
              [
                'landmarks', 'sculptures', 'curiosities', 'billboards', 'no-flusher',
                'book-swaps', 'reading', 'playlists', 'murals', 'meteorites', 'flamingos',
                'street-art', 'effigies', 'kenton', 'treasures', 'underwater', 'watches',
                'doubloons', 'yellow-loot-boxes', 'scoops', 'hidden-packages',
                'clothing-pickups', 'bottles', 'style-magazines', 'new-discoveries'
              ].includes(k)
          )
        );
      } else if (presetKey === '100') {
        addAll([
          'safehouses', 'garages', 'side-missions', 'jewelry', 'payday-loans',
          'banks', 'big-banks', 'operations', 'convenience', 'liquor', 'fast-food',
          'pawn-shops', 'fishing', 'hunting', 'golf', 'hoops', 'pool', 'races',
          'shooting-ranges', 'arcade', 'drone-races', 'meditations',
          'stunt-jumps', 'under-bridges', 'knife-flights', 'base-jumps',
          'landmarks', 'sculptures', 'curiosities', 'billboards', 'no-flusher',
          'book-swaps', 'reading', 'playlists', 'flamingos', 'kenton',
          'underwater', 'style-magazines', 'unique-weapons',
          'randy-wishlist', 'moses-vehicles', 'wyman',
          ...allKeys.filter((k) => k.startsWith('cardset:') || k.startsWith('standout:'))
        ]);
      }
      if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
      renderMarkers();
    };

    restoreFilters();
    if (typeof state.refreshSidebarCounts === 'function') state.refreshSidebarCounts();
    loadCustomPinsForProfile();
    renderMarkers();
    updateTabCounts();
    renderThresholdsAndOverall();
    updateCatalogSubcatDropdown();
    renderCatalogTable(true);
    renderExploredRegions();
    initGlobalMapSearch();
    initProfileControls((sp, opts) => {
      applyServerProgress(sp, opts);
      loadCustomPinsForProfile();
    });
    initV13Controls(applyFilterPreset);
    checkAppUpdates();

    // 3. Connect live telemetry WebSocket
    connectWebSocket();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
