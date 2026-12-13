'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require(path.resolve(__dirname, '..', 'server', 'node_modules', 'ws'));

const CHROME_CANDIDATES = [
  path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
];

const DASHBOARD_URL = process.env.QA_URL || 'http://127.0.0.1:8080/';
const UDP_PORT = Number(process.env.QA_UDP_PORT || 8766);
const SCREENSHOT_PATH = process.argv.includes('--screenshot')
  ? process.argv[process.argv.indexOf('--screenshot') + 1]
  : path.join(os.tmpdir(), 'lootgoblin_beta_qa.png');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function findBrowserBinary() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome/Edge executable found on system.');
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

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.nextPromptReply = 'QA Profile 2';
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (msg.id) {
        const slot = this.pending.get(msg.id);
        if (slot) {
          this.pending.delete(msg.id);
          if (msg.error) slot.reject(new Error(`${msg.error.message} (${msg.error.code})`));
          else slot.resolve(msg.result);
        }
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'Uncaught JS exception';
        this.exceptions.push(desc);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(text);
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        const type = msg.params?.type;
        const promptText = type === 'prompt' ? this.nextPromptReply : undefined;
        this.call('Page.handleJavaScriptDialog', { accept: true, promptText }).catch(() => {});
      }
    });
    await this.call('Runtime.enable');
    await this.call('Page.enable');
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.call('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed';
      throw new Error(desc);
    }
    return res.result ? res.result.value : undefined;
  }

  async waitFor(expression, label, timeoutMs = 15000) {
    const started = Date.now();
    let lastVal;
    while (Date.now() - started < timeoutMs) {
      lastVal = await this.eval(expression);
      if (lastVal) return lastVal;
      await sleep(140);
    }
    const diag = await this.eval(`return window.__qaDiag ?? null;`).catch(() => null);
    throw new Error(`Timeout (${timeoutMs}ms) waiting for: ${label} (last=${JSON.stringify(lastVal)}, diag=${JSON.stringify(diag)})`);
  }

  close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }
}

async function waitForCdpTarget(profile, urlPrefix, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.url && t.url.startsWith(urlPrefix));
        if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
      }
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for isolated Chrome at ${urlPrefix}`);
}

async function run() {
  const health = await fetch(new URL('/api/health', DASHBOARD_URL)).then(r => r.json());
  assert.equal(health.gameCommandsEnabled, false, 'Use an isolated tracker with CMD_UDP_PORT=0');
  assert.equal(health.ports.udp, UDP_PORT, 'QA_UDP_PORT must match the test server');
  assert.equal(health.wsClients, 0, 'Use a dedicated server without active users');
  const browserBin = findBrowserBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lootgoblin-qa-chrome-'));
  const chromeProc = spawn(
    browserBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1600,1000',
      DASHBOARD_URL,
    ],
    { stdio: 'ignore', detached: false }
  );

  let cdp = null;
  const results = [];
  const record = (name, detail) => {
    results.push({ name, ok: true, detail });
    console.log(`[PASS] ${name}: ${detail}`);
  };

  try {
    const wsUrl = await waitForCdpTarget(userDataDir, new URL(DASHBOARD_URL).origin + '/');
    cdp = new CdpClient(wsUrl);
    await cdp.connect();

    // 1. Boot, WebSocket Connected, Marker Count, 0 nearest-target buttons
    const bootState = await cdp.waitFor(
      `const ws = document.getElementById('ws-status')?.textContent?.trim();
       const mc = Number(document.getElementById('marker-count')?.textContent || '0');
       const rows = document.querySelectorAll('#catalog-tbody tr .btn-jump-map').length;
       return ws === 'Connected' && mc > 1000 && rows > 0 ? { ws, mc, rows } : null;`,
      'Dashboard boot + WebSocket Connected + catalog loaded',
      20000
    );
    const nearestButtons = await cdp.eval(
      `return Array.from(document.querySelectorAll('button, a')).filter((el) => /nearest|closest/i.test(el.textContent + ' ' + el.title + ' ' + el.id)).length;`
    );
    assert.equal(nearestButtons, 0, 'Must have zero nearest-target buttons');
    assert.equal(cdp.exceptions.length, 0, `Uncaught exceptions on boot: ${cdp.exceptions.join('; ')}`);
    record('1. Boot & WS & Exclusion check', `ws=${bootState.ws}, markers=${bootState.mc}, catalogJumpBtns=${bootState.rows}, nearestBtns=${nearestButtons}`);

    // 2. Beta UI Visibility, Clipping & z-index
    const uiBox = await cdp.eval(
      `const ids = ['regions-explored-badge', 'map-global-search', 'profile-select', 'btn-profile-new', 'btn-reset-manual'];
       const boxes = {};
       for (const id of ids) {
         const el = document.getElementById(id);
         const cs = el ? getComputedStyle(el) : null;
         const r = el ? el.getBoundingClientRect() : null;
         boxes[id] = el ? { text: el.textContent?.trim(), w: Math.round(r.width), h: Math.round(r.height), display: cs.display, right: Math.round(r.right) } : null;
       }
       const tbZ = Number(getComputedStyle(document.querySelector('.map-toolbar')).zIndex);
       const statusFilterRect = document.getElementById('catalog-status-filter')?.getBoundingClientRect();
       return { boxes, tbZ, sfRight: Math.round(statusFilterRect.right), vw: window.innerWidth, hasUpdatePill: Boolean(document.getElementById('btn-app-update')) };`
    );
    for (const [id, info] of Object.entries(uiBox.boxes)) {
      assert.ok(info && info.w > 0 && info.h > 0 && info.display !== 'none', `${id} must be visible, got ${JSON.stringify(info)}`);
    }
    assert.ok(uiBox.tbZ >= 1100, `.map-toolbar z-index (${uiBox.tbZ}) must be >= 1100`);
    assert.ok(uiBox.sfRight <= uiBox.vw, `#catalog-status-filter clipped (${uiBox.sfRight} > ${uiBox.vw})`);
    assert.equal(uiBox.hasUpdatePill, true, '#btn-app-update must exist');
    record('2. Beta UI Visibility & z-index', `badge="${uiBox.boxes['regions-explored-badge'].text}", toolbarZ=${uiBox.tbZ}, statusRight=${uiBox.sfRight}/${uiBox.vw}`);

    // 3. Global Map Search -> Dropdown visibility -> Click -> Open Marker Popup
    await cdp.eval(
      `const inp = document.getElementById('map-global-search');
       inp.focus();
       inp.value = 'Grayson Rail';
       inp.dispatchEvent(new Event('input', { bubbles: true }));`
    );
    const searchDropdown = await cdp.waitFor(
      `const res = document.getElementById('map-search-results');
       if (!res || getComputedStyle(res).display === 'none') return null;
       const items = Array.from(res.querySelectorAll('.map-search-item'));
       const hit = items.find((b) => b.textContent.includes('Grayson Rail Tunnel'));
       if (!hit) return null;
       const iconOk = Boolean(hit.querySelector('.map-search-item-icon svg'));
       const titleOk = Boolean(hit.querySelector('.map-search-item-title'));
       const subOk = Boolean(hit.querySelector('.map-search-item-sub'));
       hit.click();
       return { count: items.length, iconOk, titleOk, subOk };`,
      'Global search dropdown & click Grayson Rail Tunnel'
    );
    assert.ok(searchDropdown.iconOk && searchDropdown.titleOk && searchDropdown.subOk, 'Search item styled classes present');
    const searchPopup = await cdp.waitFor(
      `const title = document.querySelector('.gta6-dark-popup .gta6-popup-title')?.textContent?.trim();
       const resDisplay = getComputedStyle(document.getElementById('map-search-results')).display;
       return title === 'Grayson Rail Tunnel' && resDisplay === 'none' ? { title, resDisplay } : null;`,
      'Search click opens Grayson Rail Tunnel popup and closes dropdown'
    );
    record('3. Global Map Search', `results=${searchDropdown.count}, popup="${searchPopup.title}", dropdownAfter=${searchPopup.resDisplay}`);

    // 4. "Show on map" from Checklist-only view -> auto switch to split + auto open popup
    await cdp.eval(`document.querySelector('.leaflet-popup-close-button')?.click();`);
    await cdp.waitFor(`return !document.querySelector('.gta6-dark-popup');`, 'Close Grayson popup before Checklist test');
    await cdp.eval(`document.querySelector('.view-switcher button[data-view="catalog"]')?.click();`);
    const jumpedItem = await cdp.waitFor(
      `const ws = document.getElementById('workspace');
       if (ws?.getAttribute('data-view') !== 'catalog') return null;
       const btn = document.querySelector('#catalog-tbody .btn-jump-map');
       if (!btn) return null;
       const cells = btn.closest('tr')?.querySelectorAll('td');
       const rowName = cells && cells[1] ? cells[1].textContent.trim() : '';
       btn.click();
       return rowName || 'row0';`,
      'Checklist-only view active + first jump button clicked'
    );
    const jumpPopup = await cdp.waitFor(
      `const wsView = document.getElementById('workspace')?.getAttribute('data-view');
       const title = document.querySelector('.gta6-dark-popup .gta6-popup-title')?.textContent?.trim();
       return wsView === 'split' && title && title !== 'Grayson Rail Tunnel' ? { wsView, title } : null;`,
      'Show on map switches to split and opens marker popup'
    );
    record('4. Show on map -> Auto-open popup', `clickedRow="${jumpedItem}", view=${jumpPopup.wsView}, openedPopup="${jumpPopup.title}"`);

    // 5. Manual Mark + Playthrough Profile Isolation
    const afterManual = await cdp.eval(
      `const btn = document.querySelector('.gta6-dark-popup .gta6-found-btn');
       btn.click();
       return btn.textContent?.trim();`
    );
    assert.ok(afterManual.includes('☑'), `Expected ☑ Found, got ${afterManual}`);

    await cdp.eval(`document.getElementById('btn-profile-new').click();`);
    const profile2Switched = await cdp.waitFor(
      `const sel = document.getElementById('profile-select');
       const label = sel?.options[sel.selectedIndex]?.textContent;
       return label === 'QA Profile 2' ? sel.value : null;`,
      'Switch to newly created QA Profile 2'
    );
    await cdp.eval(`document.querySelector('#catalog-tbody .btn-jump-map')?.click();`);
    const p2BtnState = await cdp.waitFor(
      `const t = document.querySelector('.gta6-dark-popup .gta6-found-btn')?.textContent?.trim();
       return t && t.includes('☐') ? t : null;`,
      'Manual mark isolated in QA Profile 2'
    );
    await cdp.eval(
      `const sel = document.getElementById('profile-select');
       sel.value = 'default';
       sel.dispatchEvent(new Event('change', { bubbles: true }));`
    );
    await cdp.waitFor(`return document.getElementById('profile-select')?.value === 'default';`, 'Switched back to default profile');
    await cdp.eval(`document.querySelector('#catalog-tbody .btn-jump-map')?.click();`);
    const defBtnState = await cdp.waitFor(
      `const t = document.querySelector('.gta6-dark-popup .gta6-found-btn')?.textContent?.trim();
       return t && t.includes('☑') ? t : null;`,
      'Manual mark preserved on default profile'
    );
    record('5. Manual Mark & Profile Isolation', `profile2="${p2BtnState}" (${profile2Switched}), default="${defBtnState}"`);

    // 6. Live UDP Injection (port 8766) covering all 6 exact-hash pin types + gang slots + checklist + region
    await sleep(300); // Let profile restoration finish before live packets arrive.
    await sendUdpJson(UDP_PORT, '127.0.0.1', {
      type: 'gang_slot_update',
      owner_hash: '0xab25ee93',
      slot: '0x0e3a164e',
      item_hash: '0xc8134591',
      taken: true,
    });
    await sendUdpJson(UDP_PORT, '127.0.0.1', {
      type: 'checklist_update',
      counts: { stunts: 12, hoops: 7, gangs: 3, meditation: 2 },
    });
    await sendUdpJson(UDP_PORT, '127.0.0.1', {
      type: 'region_update',
      slug: 'vicecity',
      name: 'Vice City',
    });
    for (const item of [
      { category: 'stunts', item_hash: '0x32417154', item_name: 'Grayson Rail Tunnel' },
      { category: 'stunts', item_hash: '0x48821fc4', item_name: 'Salton Overpass' },
      { category: 'stunts', item_hash: '0x7aef4d19', item_name: 'Rico Huxley Hotels' },
      { category: 'collectibles', item_hash: '0x94cd88a2', item_name: 'Basketball Hoop #4' },
      { category: 'collectibles', item_hash: '0x7bdb3000', item_name: 'Gold Doubloon #001' },
      { category: 'collectibles', item_hash: '0xe3ac8044', item_name: "Crowex Octane 'Orca'" },
    ]) {
      await sendUdpJson(UDP_PORT, '127.0.0.1', {
        type: 'progress_update',
        source: 'native_test',
        collected: true,
        ...item,
      });
    }
    // Verify legacy random_event proximity packet right on an encounter pin is ignored
    await sendUdpJson(UDP_PORT, '127.0.0.1', {
      type: 'progress_update',
      source: 'random_event',
      category: 'encounters',
      item_hash: '0xdeadbeef',
      pos: { x: -6388, y: 3216, z: 6 },
    });

    // 7. Verify Live Region, Thresholds, KEY VALUABLES, and ALL 6 exact-hash pin counters
    const liveRegion = await cdp.waitFor(
      `const txt = document.getElementById('regions-explored-badge')?.textContent?.trim();
       const chipVisited = document.querySelector('.chip[data-region="vice-city"]')?.classList.contains('is-visited');
       window.__qaDiag = { txt, chipVisited, profileSync: document.getElementById('profile-sync')?.checked, ws: document.getElementById('ws-status')?.textContent?.trim() };
       return txt && !txt.startsWith('0 /') && chipVisited ? { txt, chipVisited } : null;`,
      'Explored regions badge + Vice City chip .is-visited'
    );
    const liveThresholds = await cdp.waitFor(
      `const txt = document.getElementById('thresholds-list')?.innerText || '';
       return txt.includes('12/') && txt.includes('7/') && txt.includes('3/') ? txt.slice(0, 140) : null;`,
      '100% Thresholds live checklist counters'
    );
    const all6Counters = await cdp.waitFor(
      `const pills = Array.from(document.querySelectorAll('.g6-subcat-pill'));
       const getCnt = (lbl) => pills.find((p) => p.querySelector('.g6-subcat-label')?.textContent?.trim() === lbl)?.querySelector('.g6-subcat-count')?.textContent?.trim();
       const s = {
         stunts: getCnt('Stunt jumps'),
         bridges: getCnt('Under the bridges'),
         knife: getCnt('Knife flights'),
         hoops: getCnt('Basketball hoops'),
         doubloons: getCnt('Doubloons'),
         watches: getCnt('Luxury watches'),
         encounters: getCnt('Random events'),
       };
       window.__qaDiag = s;
       return s.stunts === '1/130' && s.bridges === '1/202' && s.knife === '1/40' && s.hoops === '1/100' && s.doubloons === '1/109' && s.watches === '1/39' && s.encounters === '0/883' ? s : null;`,
      'All 6 exact-hash categories updated and Random events stays 0/883'
    );
    record('6-7. All 6 Exact-Hash Syncs + Thresholds + Regions', `region="${liveRegion.txt}", counts=${JSON.stringify(all6Counters)}`);

    // 8. KEY VALUABLES Gang Ops popup & linked item jump
    await cdp.eval(
      `const inp = document.getElementById('map-global-search');
       inp.value = 'Kingpin Bowling';
       inp.dispatchEvent(new Event('input', { bubbles: true }));`
    );
    await cdp.waitFor(
      `const items = Array.from(document.querySelectorAll('#map-search-results .map-search-item'));
       const op = items.find((b) => /kingpin bowling/i.test(b.textContent) && !/crowex/i.test(b.textContent)) || items[0];
       if (!op) return null;
       op.click();
       return true;`,
      'Select Kingpin Bowling operation from search'
    );
    const kvCheck = await cdp.waitFor(
      `const host = document.querySelector('.gta6-dark-popup .gta6-kv-host');
       if (!host || !host.textContent.includes('Office Safe')) return null;
       const takenRows = host.querySelectorAll('.gta6-kv-row.is-taken').length;
       const linkBtn = host.querySelector('.gta6-kv-link:not(:disabled)');
       const txt = host.innerText.replace(/\\s+/g, ' ').trim();
       if (linkBtn) linkBtn.click();
       return { txt, takenRows, hasLink: Boolean(linkBtn) };`,
      'Kingpin Bowling KEY VALUABLES live slots & clickable link'
    );
    const kvJumped = await cdp.waitFor(
      `const t = document.querySelector('.gta6-dark-popup .gta6-popup-title')?.textContent?.trim();
       return t && t !== 'Kingpin Bowling' ? t : null;`,
      'Clicking KEY VALUABLES item opens linked item popup'
    );
    record('8. KEY VALUABLES Slots & Link Jump', `taken=${kvCheck.takenRows}, jumpedTo="${kvJumped}"`);

    // 9. Reset Manual preserves auto-detected marks & live region state while clearing manual marks
    await cdp.eval(`document.getElementById('btn-reset-manual').click();`);
    await cdp.waitFor(
      `const toasts = document.getElementById('toast-container')?.innerText || '';
       return toasts.includes('Manual marks cleared');`,
      'Toast confirming manual marks cleared'
    );
    const liveRegionAfterReset = await cdp.waitFor(
      `const txt = document.getElementById('regions-explored-badge')?.textContent?.trim();
       const chipVisited = document.querySelector('.chip[data-region="vice-city"]')?.classList.contains('is-visited');
       return txt && !txt.startsWith('0 /') && chipVisited ? txt : null;`,
      'Explored regions preserved after Reset Manual'
    );
    await cdp.eval(
      `const inp = document.getElementById('map-global-search');
       inp.value = 'Grayson Rail Tunnel';
       inp.dispatchEvent(new Event('input', { bubbles: true }));`
    );
    await cdp.waitFor(
      `const hit = document.querySelector('#map-search-results .map-search-item');
       if (!hit) return null;
       hit.click();
       return true;`,
      'Open Grayson Rail Tunnel after Reset Manual'
    );
    const autoPreserved = await cdp.waitFor(
      `const t = document.querySelector('.gta6-dark-popup .gta6-found-btn')?.textContent?.trim();
       return t?.includes('☑') ? t : null;`,
      'Auto-detected mark preserved after Reset Manual'
    );
    await cdp.eval(`document.querySelector('#catalog-tbody .btn-jump-map')?.click();`);
    const manualCleared = await cdp.waitFor(
      `const t = document.querySelector('.gta6-dark-popup .gta6-found-btn')?.textContent?.trim();
       return t?.includes('☐') ? t : null;`,
      'Manual mark cleared after Reset Manual'
    );
    record('9. Reset Manual Preserves Auto Progress', `manualNow="${manualCleared}", autoPreserved="${autoPreserved}", region="${liveRegionAfterReset}"`);

    // 10. Region Filter Chips + Auto-Reset on Search Jump
    const beforeRegionMc = await cdp.eval(`return Number(document.getElementById('marker-count')?.textContent || '0');`);
    await cdp.eval(`document.querySelector('.chip[data-region="vice-city"]')?.click();`);
    const vcMc = await cdp.waitFor(
      `const mc = Number(document.getElementById('marker-count')?.textContent || '0');
       const active = document.querySelector('.chip[data-region="vice-city"]')?.classList.contains('active');
       return active && mc > 0 && mc < ${beforeRegionMc} ? mc : null;`,
      'Vice City region chip filters visible markers'
    );
    await cdp.eval(`document.querySelector('.chip[data-region="port-gellhorn"]')?.click();`);
    await cdp.waitFor(
      `return document.querySelector('.chip[data-region="port-gellhorn"]')?.classList.contains('active');`,
      'Port Gellhorn chip activated'
    );
    await cdp.eval(
      `const inp = document.getElementById('map-global-search');
       inp.value = 'Crowex Octane';
       inp.dispatchEvent(new Event('input', { bubbles: true }));`
    );
    await cdp.waitFor(
      `const hit = Array.from(document.querySelectorAll('#map-search-results .map-search-item')).find((b) => b.textContent.includes('Kingpin Bowling'));
       if (!hit) return null;
       hit.click();
       return true;`,
      'Jump to non-Port-Gellhorn marker via search'
    );
    const resetChipAll = await cdp.waitFor(
      `return document.querySelector('.chip[data-region="all"]')?.classList.contains('active') ? true : null;`,
      'Region chip automatically resets to All on cross-region jump'
    );
    record('10. Region Filter Chips & Auto-Reset', `all=${beforeRegionMc}, viceCity=${vcMc}, autoResetAll=${resetChipAll}`);

    // 11. All 5 Catalog Tabs + Jump Popup on Weapons & Gang Ops
    const tabResults = {};
    for (const tab of ['vehicles', 'gang_operations', 'robberies', 'weapons', 'collectibles']) {
      await cdp.eval(`document.querySelector('#catalog-tabs .tab[data-tab="${tab}"]')?.click();`);
      const rowCnt = await cdp.waitFor(
        `const active = document.querySelector('#catalog-tabs .tab[data-tab="${tab}"]')?.classList.contains('active');
         const n = document.querySelectorAll('#catalog-tbody tr').length;
         return active && n > 5 ? n : null;`,
        `Catalog tab ${tab} populated`
      );
      tabResults[tab] = rowCnt;
      if (tab === 'weapons' || tab === 'gang_operations') {
        await cdp.eval(`
          window.__qaDiag = Array.from(document.querySelectorAll('.gta6-dark-popup')).map((p) => ({
            title: p.querySelector('.gta6-popup-title')?.textContent?.trim(),
            opacity: getComputedStyle(p).opacity,
            btns: p.querySelectorAll('.leaflet-popup-close-button').length
          }));
          document.querySelectorAll('.leaflet-popup-close-button').forEach((b) => b.click());
        `);
        await cdp.waitFor(`return !document.querySelector('.gta6-dark-popup');`, `Close popup before jumping in ${tab}`);
        await cdp.eval(`document.querySelector('#catalog-tbody .btn-jump-map')?.click();`);
        const pop = await cdp.waitFor(
          `return document.querySelector('.gta6-dark-popup .gta6-popup-title')?.textContent?.trim() || null;`,
          `Show on map popup opened on ${tab} tab`
        );
        tabResults[`${tab}_popup`] = pop;
      }
    }
    record('11. All 5 Catalog Tabs & Jump Popups', JSON.stringify(tabResults));

    // 12. Live Telemetry UDP + Map Toolbar Controls (Follow, Hide Found, Night/Day, Clear Trail)
    await sendUdpJson(UDP_PORT, '127.0.0.1', {
      type: 'telemetry',
      pos: { x: 120.5, y: -340.2, z: 12.0 },
      heading_rad: 1.57,
      in_vehicle: true,
    });
    const telDom = await cdp.waitFor(
      `const x = document.getElementById('tel-x')?.textContent?.trim();
       const y = document.getElementById('tel-y')?.textContent?.trim();
       const m = document.getElementById('tel-mode')?.textContent?.trim();
       return x === '120.5' && y === '-340.2' && m === 'VEHICLE' ? { x, y, m } : null;`,
      'Live UDP telemetry updates HUD coordinates & vehicle mode'
    );
    const mcBeforeHide = await cdp.eval(`return Number(document.getElementById('marker-count')?.textContent || '0');`);
    await cdp.eval(`document.getElementById('btn-hide-found').click();`);
    const mcAfterHide = await cdp.waitFor(
      `const txt = document.getElementById('btn-hide-found')?.textContent || '';
       const mc = Number(document.getElementById('marker-count')?.textContent || '0');
       return txt.includes('ON') && mc < ${mcBeforeHide} ? mc : null;`,
      'Hide Found hides collected one-time markers'
    );
    await cdp.eval(`
      document.getElementById('btn-hide-found').click();
      document.getElementById('btn-follow').click();
      document.querySelector('#map-style-switcher button[data-map-style="night"]').click();
      document.getElementById('btn-clear-trail').click();
    `);
    const toolbarAfter = await cdp.eval(`return {
      follow: document.getElementById('btn-follow')?.textContent?.trim(),
      hide: document.getElementById('btn-hide-found')?.textContent?.trim(),
      nightActive: document.querySelector('#map-style-switcher button[data-map-style="night"]')?.classList.contains('active')
    };`);
    assert.ok(toolbarAfter.follow.includes('ON') && toolbarAfter.hide.includes('OFF') && toolbarAfter.nightActive);
    await cdp.eval(`
      document.getElementById('btn-follow').click();
      document.querySelector('#map-style-switcher button[data-map-style="map"]').click();
    `);
    record('12. Live Telemetry & Toolbar Controls', `tel=${telDom.x},${telDom.y} (${telDom.m}), hideFound=${mcBeforeHide}->${mcAfterHide}`);

    // 13. Modals: Calibration Modal/Banner, VODKA/LARPCity Setup Modal, Phone QR Modal
    await cdp.eval(`document.getElementById('btn-calibrate').click();`);
    await cdp.waitFor(`return !document.getElementById('calib-modal')?.classList.contains('hidden');`, 'Calibration modal opened');
    await cdp.eval(`document.getElementById('btn-calib-pick-mode').click();`);
    await cdp.waitFor(`return !document.getElementById('calib-banner')?.classList.contains('hidden');`, 'Calibration pick-mode banner opened');
    await cdp.eval(`document.getElementById('btn-calib-cancel').click();`);
    await cdp.waitFor(`return document.getElementById('calib-banner')?.classList.contains('hidden');`, 'Calibration banner cancelled');

    await cdp.eval(`document.getElementById('btn-vodka-setup').click();`);
    await cdp.waitFor(`return !document.getElementById('vodka-modal')?.classList.contains('hidden') && (document.getElementById('vodka-status-pills')?.children?.length || 0) > 0;`, 'Setup modal opened & loaded');
    await sleep(250);
    assert.ok(await cdp.eval(`
      const btn = document.getElementById('btn-connect-saves');
      btn.scrollIntoView({block: 'center', behavior: 'instant'});
      const r = btn.getBoundingClientRect();
      if (!btn.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))) return false;
      const previous = window.confirm;
      let asked = false;
      window.confirm = text => { asked = !!text; return false; };
      try { btn.click(); } finally { window.confirm = previous; }
      return asked && !btn.disabled && !!document.getElementById('save-import-status').textContent.trim();
    `), 'Local save import is visible and cancellation leaves it idle');
    await cdp.eval(`document.querySelector('[data-browse-target="input-vodka-dir"]')?.click();`);
    const fpOpened = await cdp.waitFor(
      `const fp = document.getElementById('folder-picker-modal');
       const drives = document.querySelectorAll('#fp-drives .fp-drive-chip').length;
       const rows = document.querySelectorAll('#fp-list .fp-row').length;
       const btn = document.querySelector('[data-browse-target="input-vodka-dir"]');
       return fp && !fp.classList.contains('hidden') && drives >= 1 && rows >= 1 && btn && !btn.disabled ? { drives, rows, btnText: btn.textContent.trim() } : null;`,
      'Browse button opens in-app folder picker with drives & folders'
    );
    await cdp.eval(`document.getElementById('btn-fp-select').click();`);
    await cdp.waitFor(`return document.getElementById('folder-picker-modal')?.classList.contains('hidden');`, 'Folder picker closes on Select');
    const vodkaPathAfterBrowse = await cdp.eval(`return document.getElementById('input-vodka-dir')?.value?.trim() || '';`);
    assert.ok(vodkaPathAfterBrowse.length > 0, 'Browse folder picker must populate input-vodka-dir');
    await cdp.eval(`document.querySelector('#runtime-mode-switcher [data-runtime-mode="larpcity"]')?.click();`);
    const larpSwitchOk = await cdp.waitFor(`return document.getElementById('btn-vodka-deploy')?.textContent?.includes('LARPCity');`, 'Switch runtime to LARPCity in Setup modal');
    await cdp.eval(`document.querySelector('#runtime-mode-switcher [data-runtime-mode="vodka"]')?.click(); document.getElementById('btn-vodka-close').click();`);

    await cdp.eval(`document.getElementById('btn-phone-qr').click();`);
    const lanUrl = await cdp.waitFor(
      `const modal = document.getElementById('qr-modal');
       const u = document.getElementById('phone-lan-url')?.textContent?.trim();
       return modal && !modal.classList.contains('hidden') && u && u.startsWith('http://') ? u : null;`,
      'Phone QR modal opened with LAN URL'
    );
    await cdp.eval(`document.getElementById('btn-qr-close').click();`);
    record('13. Modals (Calibration, Setup, Phone QR)', `larpSwitch=${larpSwitchOk}, lanUrl="${lanUrl}"`);

    // 14. Update Checker API, Local Self-Update Modal & Zero Console Errors
    const updateApi = await cdp.eval(`return await (await fetch('/api/app/update-check')).json();`);
    assert.equal(updateApi.currentVersion, '1.3.4', 'Update API must report 1.3.4');
    assert.equal(typeof updateApi.canSelfUpdate, 'boolean', 'Update API must expose canSelfUpdate boolean');
    const pillRect = await cdp.eval(
      `const pill = document.getElementById('btn-app-update');
       pill.textContent = '⬆ Update v1.3.4';
       pill.classList.remove('hidden');
       pill.hidden = false;
       if (typeof window.openAppUpdateModal === 'function') {
         window.openAppUpdateModal({
           currentVersion: '1.3.4',
           latestVersion: '1.3.4',
           downloadSize: 28 * 1024 * 1024,
           downloadUrl: 'https://github.com/Matotoru/LootGoblinTracker/releases/download/v1.3.4/LootGoblinTracker-Portable.zip',
           releaseUrl: 'https://github.com/Matotoru/LootGoblinTracker/releases/tag/v1.3.4',
           canSelfUpdate: true
         });
       }
       const r = pill.getBoundingClientRect();
       const m = document.getElementById('app-update-modal');
       const cardRect = m?.querySelector('.modal-card')?.getBoundingClientRect();
       const instBtn = document.getElementById('btn-upd-install');
       const ghLink = document.getElementById('upd-github-link');
       const okModal = Boolean(m && !m.classList.contains('hidden') && cardRect && cardRect.width > 200 && instBtn && !instBtn.disabled && ghLink);
       document.getElementById('btn-upd-close')?.click();
       pill.classList.add('hidden');
       pill.hidden = true;
       return { w: Math.round(r.width), h: Math.round(r.height), okModal };`
    );
    assert.ok(pillRect.w > 40 && pillRect.h > 15, 'Update pill must have visible box when shown');
    assert.equal(pillRect.okModal, true, 'Self-update modal must open visibly with Install button & GitHub link');
    record('14. Update Check API & Self-Update Modal', `version=${updateApi.currentVersion}, betaChannel=${updateApi.betaChannel}, modalOk=${pillRect.okModal}`);

    // 15. v1.3.0 Interactive UI Features (Game: Live, Sound, EN/RU, Setup Beta+OBS, Filter Presets, Trail, GPS Waypoint, Route Mode, 4 Extended Tabs)
    const gameLive = await cdp.waitFor(
      `const gp = document.getElementById('game-pill');
       const txt = document.getElementById('game-status')?.textContent?.trim();
       return gp && gp.classList.contains('is-live') && txt === 'Game: Live' ? txt : null;`,
      'Game: Live pill active after UDP telemetry'
    );

    await cdp.eval(`document.getElementById('btn-sound-toggle').click();`);
    const soundOffTxt = await cdp.eval(`return document.getElementById('btn-sound-toggle')?.textContent?.trim();`);
    assert.equal(soundOffTxt, '🔇');
    await cdp.eval(`document.getElementById('btn-sound-toggle').click();`);

    await cdp.eval(`document.querySelector('[data-lang-select="ru"]').click();`);
    const ruSetupTxt = await cdp.waitFor(
      `const t = document.getElementById('btn-vodka-setup')?.textContent?.trim();
       return t && t.includes('Настройка') ? t : null;`,
      'EN/RU language switch applies Russian labels'
    );
    await cdp.eval(`document.querySelector('[data-lang-select="en"]').click();`);
    await cdp.waitFor(
      `return document.getElementById('btn-vodka-setup')?.textContent?.includes('Setup');`,
      'EN/RU language switch restores English labels'
    );

    await cdp.eval(`document.getElementById('btn-vodka-setup').click();`);
    const betaObsCheck = await cdp.waitFor(
      `const modal = document.getElementById('vodka-modal');
       const chk = document.getElementById('chk-beta-updates');
       const obs = document.getElementById('obs-overlay-url')?.value || '';
       const updBtn = document.getElementById('btn-check-app-update');
       return modal && !modal.classList.contains('hidden') && chk && updBtn && obs.includes('/overlay') ? { obs, checked: chk.checked } : null;`,
      'Setup modal exposes #chk-beta-updates, #btn-check-app-update and OBS overlay URL'
    );
    await cdp.eval(`document.getElementById('btn-check-app-update').click();`);
    await cdp.waitFor(
      `const out = document.getElementById('vodka-output');
       return out && !out.classList.contains('hidden') && out.textContent.includes('1.3.4') ? out.textContent : null;`,
      'Check Updates button shows update check result in Setup output'
    );
    await cdp.eval(`document.getElementById('btn-vodka-close').click();`);

    await cdp.eval(`document.querySelector('#filter-presets .preset-btn[data-preset="weapons"]')?.click();`);
    const weaponsMc = await cdp.waitFor(
      `const mc = Number(document.getElementById('marker-count')?.textContent || '0');
       return mc > 0 && mc < 1000 ? mc : null;`,
      'Weapons filter preset narrows map markers'
    );
    await cdp.eval(`document.querySelector('#filter-presets .preset-btn[data-preset="all"]')?.click();`);
    const allPresetMc = await cdp.waitFor(
      `const mc = Number(document.getElementById('marker-count')?.textContent || '0');
       return mc > 1000 ? mc : null;`,
      'All filter preset restores full map markers'
    );

    assert.equal(await cdp.eval(`return Boolean(document.getElementById('btn-fog-overlay'));`), false);
    await cdp.eval(`document.getElementById('btn-trail').click();`);
    await cdp.waitFor(`return document.querySelector('#btn-trail[aria-pressed="false"]') &&
      document.getElementById('btn-clear-trail').disabled;`, 'Trail disabled');

    // Waypoint from popup
    await cdp.eval(`document.querySelector('#catalog-tbody .btn-jump-map')?.click();`);
    await cdp.waitFor(`return document.querySelector('.gta6-dark-popup .gta6-wp-btn');`, 'Popup Waypoint button present');
    await cdp.eval(`document.querySelector('.gta6-dark-popup .gta6-wp-btn').click();`);
    const wpPillTxt = await cdp.waitFor(
      `const p = document.getElementById('waypoint-pill');
       const t = document.getElementById('waypoint-pill-text')?.textContent?.trim();
       return p && !p.classList.contains('hidden') && t && t.startsWith('📍') ? t : null;`,
      'Waypoint pill displays after popup Waypoint click'
    );
    const hasToast = (message, count = 1) => `return Array.from(document.querySelectorAll('#toast-container .toast'))
      .filter(el => el.textContent.includes(${JSON.stringify(message)})).length >= ${count};`;
    assert.equal(await cdp.eval(hasToast('GPS waypoint set in-game!')), false, 'HTTP acceptance alone cannot confirm GPS');
    const gpsAck = { type: 'waypoint_ack', action: 'set', waypoint_active: true, blip: 0, has_blip_native: false };
    await sendUdpJson(UDP_PORT, '127.0.0.1', { ...gpsAck, ok: false });
    await cdp.waitFor(hasToast('The in-game GPS waypoint was not confirmed'), 'Previous active pin is not a successful set');
    await sendUdpJson(UDP_PORT, '127.0.0.1', { ...gpsAck, ok: true, waypoint_active: false });
    await cdp.waitFor(hasToast('The in-game GPS waypoint was not confirmed', 2), 'Inactive waypoint cannot confirm set');
    assert.equal(await cdp.eval(hasToast('GPS waypoint set in-game!')), false);
    await sendUdpJson(UDP_PORT, '127.0.0.1', { ...gpsAck, ok: true });
    await cdp.waitFor(hasToast('GPS waypoint set in-game!'), 'Plugin confirms GPS');
    await cdp.eval(`document.getElementById('btn-waypoint-clear').click();`);
    await cdp.waitFor(`return document.getElementById('waypoint-pill')?.classList.contains('hidden');`, 'Waypoint pill hides after clear');
    assert.equal(await cdp.eval(hasToast('In-game GPS waypoint removed')), false, 'HTTP acceptance alone cannot confirm clear');
    await sendUdpJson(UDP_PORT, '127.0.0.1', { ...gpsAck, action: 'clear', ok: false, waypoint_active: false });
    await cdp.waitFor(hasToast('Removing the in-game GPS waypoint was not confirmed'), 'Failed clear is reported');
    await sendUdpJson(UDP_PORT, '127.0.0.1', { ...gpsAck, action: 'clear', ok: true });
    await cdp.waitFor(hasToast('Removing the in-game GPS waypoint was not confirmed', 2), 'Active waypoint cannot confirm clear');
    assert.equal(await cdp.eval(hasToast('In-game GPS waypoint removed')), false);
    await sendUdpJson(UDP_PORT, '127.0.0.1', { ...gpsAck, action: 'clear', ok: true, waypoint_active: false });
    await cdp.waitFor(hasToast('In-game GPS waypoint removed'), 'Plugin confirms clear');

    // Route planner + Single-Canvas Marker Hit-Testing + Map Tile LRU Cache QA
    await cdp.eval(`document.querySelectorAll('.leaflet-popup-close-button').forEach((b) => b.click());`);
    await cdp.waitFor(`return !document.querySelector('.gta6-dark-popup');`, 'Close popup before canvas pin QA');

    const canvasPinState = await cdp.waitFor(
      `const domPins = document.querySelectorAll('.gta6-map-pin').length;
       const cvs = document.querySelector('canvas.gta6-marker-canvas');
       const stats = typeof window.__markerLayerStats === 'function' ? window.__markerLayerStats() : null;
       return domPins === 0 && cvs && cvs.width > 100 && stats && stats.firstPinClientPos ? { domPins, cw: cvs.width, ch: cvs.height, stats } : null;`,
      'Single-canvas marker layer active with zero DOM SVG pins and rendered hit pin'
    );
    const canvasPinHit = await cdp.eval(`return window.__qaClickCanvasPin?.() || null;`);
    assert.ok(canvasPinHit && canvasPinHit.type === 'pin', `Canvas pin hit-test must select a pin, got ${JSON.stringify(canvasPinHit)}`);
    await cdp.waitFor(`return Boolean(document.querySelector('.gta6-dark-popup .gta6-popup-title'));`, 'Clicking canvas pin opens popup cleanly');
    await cdp.eval(`document.querySelectorAll('.leaflet-popup-close-button').forEach((b) => b.click());`);
    await cdp.waitFor(`return !document.querySelector('.gta6-dark-popup');`, 'Close canvas pin popup');

    // Verify Route Planner works by clicking rendered canvas pin
    await cdp.eval(`document.getElementById('btn-route-mode').click();`);
    await cdp.waitFor(`return document.getElementById('btn-route-mode')?.classList.contains('active');`, 'Route mode ON');
    await cdp.waitFor(`return window.__markerLayerStats()?.firstPinClientPos;`, 'Route-mode canvas pin render');
    const routePinHit = await cdp.eval(`return window.__qaClickCanvasPin?.() || null;`);
    assert.ok(routePinHit && routePinHit.type === 'pin', `Canvas route hit-test must select a pin, got ${JSON.stringify(routePinHit)}`);
    const routeTxt = await cdp.waitFor(
      `const b = document.getElementById('btn-route-clear');
       return b && !b.classList.contains('hidden') && b.textContent.includes('Clear Route') ? b.textContent.trim() : null;`,
      'Route mode adds stop and reveals Clear Route button'
    );
    await cdp.eval(`document.getElementById('btn-route-clear').click(); document.getElementById('btn-route-mode').click();`);

    // Verify Tile LRU Cache hits after zoom-out + zoom-back-in via real UI buttons
    await cdp.eval(`document.querySelector('.leaflet-control-zoom-out')?.click();`);
    await sleep(400);
    await cdp.eval(`document.querySelector('.leaflet-control-zoom-in')?.click();`);
    await sleep(400);
    const tileStatsAfterPan = await cdp.eval(`return window.LeonidaHDMap ? window.LeonidaHDMap.getStats() : null;`);
    assert.ok(tileStatsAfterPan && tileStatsAfterPan.cacheSize > 0, `Tile cache must be populated, got ${JSON.stringify(tileStatsAfterPan)}`);
    assert.ok(tileStatsAfterPan.cacheHits > 0, `Tile LRU cache must have cache hits on zoom/pan back, got ${JSON.stringify(tileStatsAfterPan)}`);

    // 4 Extended Tabs
    const extTabs = {};
    for (const t of ['challenges', 'trophies', 'animals', 'side_missions']) {
      await cdp.eval(`document.querySelector('#catalog-tabs .tab[data-tab="${t}"]')?.click();`);
      const info = await cdp.waitFor(
        `const act = document.querySelector('#catalog-tabs .tab[data-tab="${t}"]')?.classList.contains('active');
         const rows = document.querySelectorAll('#catalog-tbody tr').length;
         const cnt = document.getElementById('tab-cnt-${t}')?.textContent?.trim() || '';
         return act && rows >= 8 ? { rows, cnt } : null;`,
        `Extended tab ${t} populated`
      );
      assert.ok(Number(info.cnt.split('/')[1]) > 0, t + ' needs a nonempty catalog');
      if (t === 'animals') {
        assert.ok(await cdp.eval(`
          const rows = [...document.querySelectorAll('#catalog-tbody tr')];
          const shark = rows.find(row => row.textContent.includes('Blacktip Shark'));
          const gator = rows.find(row => row.textContent.includes('Albino American Alligator'));
          return !!shark && !shark.querySelector('.btn-jump-map') && !!gator?.querySelector('.btn-jump-map');`),
          'Only animals with confirmed locations should have a jump button');
      }
      extTabs[t] = info;
    }
    await cdp.eval(`document.querySelector('#catalog-tabs .tab[data-tab="collectibles"]')?.click();`);

    const countParities = await cdp.eval(`
      const pills = Array.from(document.querySelectorAll('.g6-subcat-pill'));
      const totalOf = (lbl) => {
        const txt = pills.find((p) => p.querySelector('.g6-subcat-label')?.textContent?.trim() === lbl)?.querySelector('.g6-subcat-count')?.textContent?.trim() || '0/0';
        return Number(txt.split('/')[1] || 0);
      };
      return {
        styleMagazines: totalOf('Style magazines'),
        nightclubs: totalOf('Nightclubs'),
        uniqueWeapons: totalOf('Unique weapons'),
        bars: totalOf('Bars'),
        kenton: totalOf("Kenton's treasures"),
        banks: totalOf('Banks'),
        golf: totalOf('Golf'),
        gangTab: document.getElementById('tab-cnt-gang_operations')?.textContent?.trim() || '',
        vehTabTotal: Number((document.getElementById('tab-cnt-vehicles')?.textContent?.split('/')[1]) || 0),
        weapTabTotal: Number((document.getElementById('tab-cnt-weapons')?.textContent?.split('/')[1]) || 0),
        thresholdsCount: document.querySelectorAll('#thresholds-list .threshold-item').length,
        standoutClassPills: document.querySelectorAll('.g6-section[data-sec="standout-vehicles"] .g6-subcat-pill').length,
        standoutSecHasMuscle: Boolean(Array.from(document.querySelectorAll('.g6-section[data-sec="standout-vehicles"] .g6-subcat-label')).some((el) => el.textContent.trim() === 'Muscle Cars'))
      };
    `);
    assert.equal(countParities.styleMagazines, 45, 'Style magazines must be 45');
    assert.equal(countParities.nightclubs, 6, 'Nightclubs must be 6');
    assert.ok(countParities.uniqueWeapons >= 117, `Unique weapons >= 117, got ${countParities.uniqueWeapons}`);
    assert.ok(countParities.bars >= 158, `Bars >= 158, got ${countParities.bars}`);
    assert.ok(countParities.kenton >= 41, `Kenton's treasures >= 41, got ${countParities.kenton}`);
    assert.ok(countParities.banks >= 14, `Banks >= 14, got ${countParities.banks}`);
    assert.ok(countParities.golf >= 6, `Golf >= 6, got ${countParities.golf}`);
    assert.equal(countParities.gangTab, '0/40', 'Gang Ops catalog must be 40');
    assert.equal(countParities.thresholdsCount, 35, 'Official 100% thresholds must have all 35 rows');
    assert.ok(countParities.standoutClassPills >= 10 && countParities.standoutSecHasMuscle, 'Standout Vehicles sidebar section must be split by class');
    assert.ok(countParities.vehTabTotal > 550, `Vehicles tab total > 550 (Base + Standout), got ${countParities.vehTabTotal}`);
    assert.ok(countParities.weapTabTotal >= 196, `Weapons tab total >= 196 (130 Unique + Standard), got ${countParities.weapTabTotal}`);

    record(
      '15. v1.3.0 UI Features & 4 Extended Tabs',
      `game=${gameLive}, ru="${ruSetupTxt}", obs="${betaObsCheck.obs}", wp="${wpPillTxt}", route="${routeTxt}", tabs=${JSON.stringify(extTabs)}, parities=${JSON.stringify(countParities)}`
    );

    // 16. OBS /overlay + Mobile 390x844 Responsive Layout + Final Screenshots
    const ovCheck = await cdp.eval(`
      const r = await fetch('/overlay');
      const txt = await r.text();
      return { status: r.status, hasTitle: txt.includes('LOOTGOBLIN 100%') };
    `);
    assert.equal(ovCheck.status, 200);
    assert.equal(ovCheck.hasTitle, true);

    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(250);
    const mobCheck = await cdp.waitFor(
      `const nav = document.getElementById('mobile-nav');
       const navShown = nav && getComputedStyle(nav).display !== 'none';
       const sw = document.documentElement.scrollWidth;
       return navShown && sw <= 395 ? { sw } : null;`,
      'Mobile bottom navigation visible without horizontal overflow'
    );
    await cdp.eval(`document.querySelector('#mobile-nav .mob-nav-btn[data-mob-pane="filters"]')?.click();`);
    await cdp.waitFor(`return getComputedStyle(document.querySelector('.sidebar')).display !== 'none';`, 'Mobile Filters pane opens');
    await cdp.eval(`document.querySelector('#mobile-nav .mob-nav-btn[data-mob-pane="catalog"]')?.click();`);
    await cdp.waitFor(`return getComputedStyle(document.querySelector('.catalog-pane')).display !== 'none';`, 'Mobile Checklist pane opens');
    await cdp.eval(`document.querySelector('#mobile-nav .mob-nav-btn[data-mob-pane="map"]')?.click();`);
    await sleep(250);
    const mobileShotPath = path.join(path.dirname(SCREENSHOT_PATH), 'v1.3.0_mobile_qa.png');
    fs.mkdirSync(path.dirname(mobileShotPath), { recursive: true });
    const mobShot = await cdp.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(mobileShotPath, Buffer.from(mobShot.data, 'base64'));

    await cdp.call('Emulation.clearDeviceMetricsOverride');
    await sleep(250);

    // Open Kingpin Bowling popup for desktop screenshot verification of live KEY VALUABLES
    await cdp.eval(
      `const inp = document.getElementById('map-global-search');
       inp.value = 'Kingpin Bowling';
       inp.dispatchEvent(new Event('input', { bubbles: true }));`
    );
    await cdp.waitFor(
      `const op = Array.from(document.querySelectorAll('#map-search-results .map-search-item')).find((b) => /kingpin bowling/i.test(b.textContent) && !/crowex/i.test(b.textContent));
       if (!op) return null;
       op.click();
       return true;`,
      'Open Kingpin Bowling for final screenshot'
    );
    await cdp.waitFor(`return document.querySelector('.gta6-dark-popup .gta6-kv-host')?.textContent?.includes('Office Safe');`, 'Kingpin Bowling KEY VALUABLES visible for screenshot');
    await sleep(350);

    const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
    const udp = data => sendUdpJson(UDP_PORT, '127.0.0.1', data);
    const move = x => udp({ type: 'telemetry', x, y: 120, z: 2 });
    const reload = async () => {
      await cdp.eval(`window.__oldPage = true;`);
      await cdp.call('Page.reload');
      await cdp.waitFor(`return !window.__oldPage && document.getElementById('ws-status')?.textContent.trim() === 'Connected';`, 'Reconnect after reload');
    };
    await cdp.eval(`await fetch('/api/game/waypoint', {method:'POST', body:JSON.stringify({x:900,y:120})});`);
    await cdp.waitFor(`return !!document.querySelector('.gta6-wp-pin');`, 'GPS marker visible');
    await move(895);
    await cdp.waitFor(`return !document.querySelector('.gta6-wp-pin') && document.querySelector('#waypoint-pill').hidden;`, 'Arrival clears pin and pill');
    await udp({ type: 'progress_update', category: 'vehicles', item_hash: '0x00000000c1e908d2', source: 'vehicle_driven' });
    await cdp.waitFor(`window.__qaDiag = { vehicles: document.querySelector('#tab-cnt-vehicles').textContent,
      rows: (await VodkaDB.getAllProgress()).filter(x => x.category === 'vehicles').map(x => x.itemKey) };
      return window.__qaDiag.vehicles.startsWith('1/');`, 'Live vehicle matched', 3500);
    await udp({ type: 'checklist_update', counts: { cat_playlists: 7, hoops: 8 } });
    await cdp.waitFor(`return [...document.querySelectorAll('.threshold-item')].some(item =>
      /hoop/i.test(item.textContent) && item.querySelector('.threshold-nums').textContent.startsWith('8/'));`, 'Music discovery update received');
    assert.equal(await cdp.eval(`return document.querySelector('#playlist-count').value;`), '');
    await udp({ type: 'checklist_update', counts: { playlists: 4 } });
    await cdp.waitFor(`return document.querySelector('#playlist-count')?.value === '4';`, 'Playlist completion independent of music finds');
    await cdp.eval(`
      const count = document.querySelector('#playlist-count');
      count.value = '3';
      count.dispatchEvent(new Event('change'));
      document.querySelector('[data-preset="weapons"]').click();
      document.querySelector('[data-region="vice-city"]').click();
      document.querySelector('#btn-hide-found').click();
      document.querySelector('[data-tab="vehicles"]').click();
      const search = document.querySelector('#catalog-search');
      search.value = 'Banshee';
      search.dispatchEvent(new Event('input'));
      const subcat = document.querySelector('#catalog-subcat-filter');
      subcat.value = 'Base • Sports';
      subcat.dispatchEvent(new Event('change'));
      const f = document.querySelector('#catalog-status-filter');
      f.value = 'remaining';
      f.dispatchEvent(new Event('change'));
      await VodkaDB.bulkSetProgress([
        {itemKey:'weapons:0094be96',item_hash:'0094be96',category:'weapons',source:'runtime_hook',collected:true},
        {itemKey:'weapons:026f10c5',item_hash:'026f10c5',category:'weapons',source:'manual',collected:false}
      ]);`);
    await reload();
    await cdp.waitFor(`return document.querySelector('[data-preset="weapons"].active') &&
      document.querySelector('[data-region="vice-city"].active') && document.querySelector('#btn-hide-found.active') &&
      document.querySelector('#btn-trail[aria-pressed="false"]') && document.querySelector('[data-tab="vehicles"].active') &&
      document.querySelector('#catalog-status-filter').value === 'remaining' &&
      document.querySelector('#catalog-search').value === 'Banshee' &&
      document.querySelector('#catalog-subcat-filter').value === 'Base • Sports' &&
      document.querySelector('#tab-cnt-vehicles').textContent.startsWith('1/') &&
      document.querySelector('[data-subcat="unique-weapons"].is-active') &&
      !document.querySelector('[data-subcat="garages"].is-active') &&
      document.querySelector('#playlist-count').value === '3' && !document.querySelector('.gta6-wp-pin') &&
      document.querySelector('#tab-cnt-weapons').textContent.startsWith('0/');`, 'Profile filters and corrections survive reload');
    const checkInventory = `const all = await VodkaDB.getAllProgress();
      return all.some(r => r.itemKey === 'weapons:0094be96' && r.collected && r.source === 'weapon_owned') &&
        all.some(r => r.itemKey === 'weapons:026f10c5' && !r.collected && r.source === 'manual') &&
        document.querySelector('#tab-cnt-weapons').textContent.startsWith('1/');`;
    assert.deepEqual(await cdp.eval(`return (await VodkaDB.getAllProgress())
      .filter(r => r.category === 'vehicles').map(r => r.itemKey);`), ['vehicles:c1e908d2']);
    await udp({ type: 'progress_update', category: 'weapons', item_hash: '0x026f10c5', source: 'weapon_owned' });
    await cdp.eval(`window.__qaCloseSocket?.();`);
    await cdp.waitFor(`return document.getElementById('ws-status').textContent.trim() !== 'Connected';`, 'Socket closed');
    await udp({ type: 'progress_update', category: 'weapons', item_hash: '0x0094be96', source: 'weapon_owned' });
    await cdp.waitFor(`return document.getElementById('ws-status').textContent.trim() === 'Connected';`, 'Socket reconnected');
    await cdp.waitFor(checkInventory, 'Recover missed inventory event on WebSocket reconnect');
    await move(100);
    await move(200);
    await cdp.waitFor(`return document.querySelector('#tel-x').textContent.trim() === '200.0';`, 'Movement while trail disabled');
    await cdp.waitFor(checkInventory, 'Manual exclusion and inventory acquisition');
    const hasLine = `const d = document.querySelector('path.player-trail')?.getAttribute('d') || ''; return d.includes('L');`;
    assert.equal(await cdp.eval(hasLine), false);
    await cdp.eval(`document.querySelector('#btn-trail').click();`);
    await move(300);
    await cdp.waitFor(`return document.querySelector('#tel-x').textContent.trim() === '300.0';`, 'Trail starts fresh');
    assert.equal(await cdp.eval(hasLine), false);
    await move(500);
    await cdp.waitFor(hasLine, 'Trail draws after re-enable');
    await cdp.eval(`document.querySelector('#btn-trail').click();`);
    await cdp.waitFor(`return !document.querySelector('path.player-trail')?.getAttribute('d')?.includes('L');`, 'Trail removed immediately');
    await cdp.eval(`document.querySelector('[data-subcat="garages"]').click();`);
    await reload();
    await cdp.waitFor(`return document.querySelector('[data-subcat="garages"].is-active') &&
      document.querySelector('[data-subcat="unique-weapons"].is-active') &&
      !document.querySelector('#filter-presets .active');`, 'Custom map selection survives reload');
    await cdp.eval(`document.querySelectorAll('[data-sec-eye]').forEach(b => {
      const current = document.querySelector('[data-sec-eye="' + b.dataset.secEye + '"]');
      if (current.closest('.g6-section').querySelector('[data-subcat].is-active')) current.click();
    });`);
    await reload();
    assert.equal(await cdp.eval(`return document.querySelector('#marker-count').textContent;`), '0');
    await cdp.waitFor(checkInventory, 'Manual exclusion and inventory acquisition');
    await cdp.eval(`const p = document.querySelector('#profile-select'); p.value = 'qa-profile-2';
      p.dispatchEvent(new Event('change'));`);
    await cdp.waitFor(`return !document.querySelector('#profile-sync').checked &&
      document.querySelector('#playlist-count')?.value === '' &&
      document.querySelector('#tab-cnt-vehicles').textContent.startsWith('0/');`, 'New profile excludes earlier game progress');
    await reload();
    await cdp.waitFor(`return !document.querySelector('#profile-sync').checked &&
      document.querySelector('#tab-cnt-vehicles').textContent.startsWith('0/');`, 'Offline profile survives reload');
    assert.ok(await cdp.eval(`
      const rows = await VodkaDB.importAllData({progress:[
        {category:'weapons', itemKey:'weapons:0094be96', source:'runtime_hook', collected:true},
        {category:'encounters', itemKey:'encounters:event', source:'random_event', collected:true}
      ]});
      return !rows.some(r => ['weapons:0094be96','encounters:event'].includes(r.itemKey));`),
      'Legacy shop and random events must not return from backups');
    await cdp.eval(`document.getElementById('profile-sync').click();`);
    await cdp.waitFor(`return document.querySelector('#playlist-count')?.value === '4' &&
      document.querySelector('#btn-trail[aria-pressed="true"]') &&
      Number(document.querySelector('#marker-count').textContent) > 1000;`, 'Filters and playlist count isolated between profiles');

    assert.equal(cdp.exceptions.length, 0, `Uncaught JS exceptions during QA: ${cdp.exceptions.join('; ')}`);
    assert.equal(cdp.consoleErrors.length, 0, `Browser console errors during QA: ${cdp.consoleErrors.join('; ')}`);

    fs.mkdirSync(path.dirname(SCREENSHOT_PATH), { recursive: true });

    fs.writeFileSync(SCREENSHOT_PATH, Buffer.from(shot.data, 'base64'));
    record('16. OBS Overlay, Mobile Responsive & Final Screenshots', `overlay=${ovCheck.status}, mobWidth=${mobCheck.sw}, mobileShot=${mobileShotPath}, desktopShot=${SCREENSHOT_PATH}`);

    record('17. GPS arrival, trail, progress and saved filters', 'Reload, live updates and manual overrides passed');
    console.log(`\nALL ${results.length}/16 LIVE BROWSER QA CHECKS PASSED!`);
  } finally {
    if (cdp) cdp.close();
    try {
      chromeProc.kill();
    } catch {
      // ignore
    }
    await sleep(300);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

run().catch((err) => {
  console.error('[FAIL] Live Browser QA failed:', err);
  process.exit(1);
});
