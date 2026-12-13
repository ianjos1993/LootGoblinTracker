/* LootGoblin Tracker — IndexedDB Persistence & Playthrough Profiles Layer */
(function (global) {
  'use strict';

  const DB_NAME = 'VodkaTrackerDB';
  const DB_VERSION = 1;
  const STORE_PROGRESS = 'progress';
  const STORE_META = 'meta';
  const FALLBACK_STORAGE_KEY = 'vodka_tracker_fallback_v1';
  const PROFILES_KEY = 'lg_profiles_v1';
  const ACTIVE_PROFILE_KEY = 'lg_active_profile_v1';

  let dbInstance = null;
  let dbPromise = null;
  let useLocalStorageFallback = false;

  function sanitizeProfileId(raw) {
    const clean = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return clean || `run-${Date.now()}`;
  }

  function getProfiles() {
    let list = null;
    try {
      const raw = global.localStorage.getItem(PROFILES_KEY);
      if (raw) list = JSON.parse(raw);
    } catch (_err) {
      // ignore
    }
    if (!Array.isArray(list) || list.length === 0) {
      list = [{ id: 'default', name: 'Main Save' }];
    } else if (!list.some((p) => p && p.id === 'default')) {
      list.unshift({ id: 'default', name: 'Main Save' });
    }
    return list;
  }

  function saveProfiles(list) {
    try {
      global.localStorage.setItem(PROFILES_KEY, JSON.stringify(list));
    } catch (_err) {
      // ignore
    }
  }

  function getActiveProfileId() {
    try {
      const cur = global.localStorage.getItem(ACTIVE_PROFILE_KEY);
      if (cur && getProfiles().some((p) => p.id === cur)) {
        return cur;
      }
    } catch (_err) {
      // ignore
    }
    return 'default';
  }

  function setActiveProfile(profileId) {
    const valid = getProfiles().some((p) => p.id === profileId) ? profileId : 'default';
    try {
      global.localStorage.setItem(ACTIVE_PROFILE_KEY, valid);
    } catch (_err) {
      // ignore
    }
    return valid;
  }

  function createProfile(name) {
    const list = getProfiles();
    const label = String(name || '').trim() || `Playthrough ${list.length + 1}`;
    let id = sanitizeProfileId(label);
    let n = 2;
    while (list.some((p) => p.id === id)) {
      id = `${sanitizeProfileId(label)}-${n++}`;
    }
    const next = { id, name: label, createdAt: Date.now() };
    list.push(next);
    saveProfiles(list);
    setActiveProfile(id);
    return next;
  }

  function activePrefix() {
    const pid = getActiveProfileId();
    return pid === 'default' ? '' : `p:${pid}::`;
  }

  function toStoredKey(plainItemKey, pid = getActiveProfileId()) {
    if (!plainItemKey) return '';
    if (pid === 'default') return plainItemKey;
    const prefix = `p:${pid}::`;
    return plainItemKey.startsWith(prefix) ? plainItemKey : `${prefix}${plainItemKey}`;
  }

  function belongsToProfile(storedKey, pid = getActiveProfileId()) {
    if (!storedKey) return false;
    if (pid === 'default') return !storedKey.startsWith('p:');
    return storedKey.startsWith(`p:${pid}::`);
  }

  function stripProfilePrefix(storedKey, pid = getActiveProfileId()) {
    if (pid === 'default') return storedKey;
    const prefix = `p:${pid}::`;
    return storedKey.startsWith(prefix) ? storedKey.slice(prefix.length) : storedKey;
  }

  function loadFallbackState() {
    try {
      const raw = global.localStorage.getItem(FALLBACK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          progress: parsed.progress || {},
          meta: parsed.meta || {}
        };
      }
    } catch (_err) {
      // ignore
    }
    return { progress: {}, meta: {} };
  }

  function saveFallbackState(state) {
    try {
      global.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(state));
    } catch (_err) {
      // ignore
    }
  }

  function openDb() {
    if (dbInstance) return Promise.resolve(dbInstance);
    if (useLocalStorageFallback || !global.indexedDB) {
      useLocalStorageFallback = true;
      return Promise.resolve(null);
    }
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
      try {
        const req = global.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORE_PROGRESS)) {
            const store = db.createObjectStore(STORE_PROGRESS, { keyPath: 'itemKey' });
            store.createIndex('category', 'category', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_META)) {
            db.createObjectStore(STORE_META, { keyPath: 'key' });
          }
        };
        req.onsuccess = (event) => {
          dbInstance = event.target.result;
          resolve(dbInstance);
        };
        req.onerror = () => {
          useLocalStorageFallback = true;
          dbPromise = null;
          resolve(null);
        };
      } catch (_err) {
        useLocalStorageFallback = true;
        dbPromise = null;
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function getAllProgress() {
    const pid = getActiveProfileId();
    const db = await openDb();
    if (!db) {
      return Object.values(loadFallbackState().progress)
        .filter((r) => r && belongsToProfile(r.itemKey, pid))
        .map((r) => ({ ...r, itemKey: stripProfilePrefix(r.itemKey, pid) }));
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PROGRESS, 'readonly');
      const req = tx.objectStore(STORE_PROGRESS).getAll();
      req.onsuccess = () => {
        const rows = (req.result || [])
          .filter((r) => r && belongsToProfile(r.itemKey, pid))
          .map((r) => ({ ...r, itemKey: stripProfilePrefix(r.itemKey, pid) }));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function setProgressItem(record) {
    const pid = getActiveProfileId();
    const storedKey = toStoredKey(record.itemKey, pid);
    const item = {
      itemKey: storedKey,
      category: record.category || 'collectibles',
      item_hash: record.item_hash || '',
      item_name: record.item_name || '',
      collected: Boolean(record.collected),
      ...(Number.isInteger(record.count) && record.count >= 0 && record.count <= 7 ? { count: record.count } : {}),
      source: record.source || 'manual',
      slotId: record.slotId || null,
      pos: record.pos || null,
      updatedAt: record.updatedAt || Date.now()
    };

    const db = await openDb();
    if (!db) {
      const state = loadFallbackState();
      state.progress[storedKey] = item;
      saveFallbackState(state);
      return { ...item, itemKey: record.itemKey };
    }

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PROGRESS, 'readwrite');
      tx.objectStore(STORE_PROGRESS).put(item);
      tx.oncomplete = () => resolve({ ...item, itemKey: record.itemKey });
      tx.onerror = () => reject(tx.error);
    });
  }

  async function bulkSetProgress(records) {
    if (!Array.isArray(records) || records.length === 0) return;
    const pid = getActiveProfileId();
    const db = await openDb();
    if (!db) {
      const state = loadFallbackState();
      for (const r of records) {
        if (!r || !r.itemKey) continue;
        const storedKey = toStoredKey(r.itemKey, pid);
        state.progress[storedKey] = {
          itemKey: storedKey,
          category: r.category || 'collectibles',
          item_hash: r.item_hash || '',
          item_name: r.item_name || '',
          collected: Boolean(r.collected),
          ...(Number.isInteger(r.count) && r.count >= 0 && r.count <= (r.category === 'challenges' ? 80 : 7) ? { count: r.count } : {}),
          source: r.source || 'import',
          slotId: r.slotId || null,
          pos: r.pos || null,
          updatedAt: r.updatedAt || Date.now()
        };
      }
      saveFallbackState(state);
      return;
    }

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PROGRESS, 'readwrite');
      const store = tx.objectStore(STORE_PROGRESS);
      for (const r of records) {
        if (!r || !r.itemKey) continue;
        const storedKey = toStoredKey(r.itemKey, pid);
        store.put({
          itemKey: storedKey,
          category: r.category || 'collectibles',
          item_hash: r.item_hash || '',
          item_name: r.item_name || '',
          collected: Boolean(r.collected),
          ...(Number.isInteger(r.count) && r.count >= 0 && r.count <= (r.category === 'challenges' ? 80 : 7) ? { count: r.count } : {}),
          source: r.source || 'import',
          slotId: r.slotId || null,
          pos: r.pos || null,
          updatedAt: r.updatedAt || Date.now()
        });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function clearProgressBySource(sourceName) {
    const pid = getActiveProfileId();
    const all = await getAllProgress();
    const matchingKeys = all.filter((r) => r && r.source === sourceName).map((r) => toStoredKey(r.itemKey, pid));
    if (matchingKeys.length === 0) return 0;

    const db = await openDb();
    if (!db) {
      const state = loadFallbackState();
      for (const k of matchingKeys) delete state.progress[k];
      saveFallbackState(state);
      return matchingKeys.length;
    }

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PROGRESS, 'readwrite');
      const store = tx.objectStore(STORE_PROGRESS);
      for (const k of matchingKeys) {
        store.delete(k);
      }
      tx.oncomplete = () => resolve(matchingKeys.length);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function clearManualProgress() {
    return clearProgressBySource('manual');
  }

  async function getMeta(key) {
    const db = await openDb();
    if (!db) {
      return loadFallbackState().meta[key] ?? null;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => reject(req.error);
    });
  }

  async function setMeta(key, value) {
    const db = await openDb();
    if (!db) {
      const state = loadFallbackState();
      state.meta[key] = value;
      saveFallbackState(state);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put({ key, value, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function exportAllData() {
    const progress = global.VodkaDB.snapshotProgress?.() ?? await getAllProgress();
    const calibration = await getMeta('calibration');
    const settings = await getMeta('settings');
    return {
      schema: 'vodka-gta6-tracker-v1',
      profileId: getActiveProfileId(),
      exportedAt: new Date().toISOString(),
      unnamedCollectibles: global.VodkaDB.unnamedKeys?.() || [],
      progress,
      calibration,
      settings
    };
  }

  async function importAllData(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid JSON payload');
    }
    if (Array.isArray(payload.progress)) {
      const manual = new Set((await getAllProgress()).filter(r => r.source === 'manual').map(r => r.itemKey));
      const records = [];
      for (const r of payload.progress) {
        if (typeof r?.itemKey !== 'string' || !r.itemKey || r.itemKey.startsWith('p:')) {
          throw new Error('Invalid profile key in backup');
        }
        if (r.source === 'random_event' || (r.source === 'runtime_hook' && r.itemKey.startsWith('weapons:'))) continue;
        if (r.source === 'manual') {
          records.push(r);
          manual.add(r.itemKey);
        } else if (!manual.has(r.itemKey)) {
          records.push({ ...r, source: 'backup', slotId: global.VodkaDB.currentSlot?.() || null });
        }
      }
      await bulkSetProgress(records);
    }
    if (Array.isArray(payload.unnamedCollectibles)) {
      const keys = payload.unnamedCollectibles.filter(k => typeof k === 'string' && /^[a-f0-9]{8}$/.test(k));
      await setMeta('unnamed:' + getActiveProfileId(), [...new Set(keys)].slice(0, 2048));
    }
    if (payload.calibration) {
      await setMeta('calibration', payload.calibration);
    }
    if (payload.settings) {
      await setMeta('settings', payload.settings);
    }
    return getAllProgress();
  }

  global.VodkaDB = {
    openDb,
    getProfiles,
    getActiveProfileId,
    setActiveProfile,
    createProfile,
    activePrefix,
    getAllProgress,
    setProgressItem,
    bulkSetProgress,
    clearProgressBySource,
    clearManualProgress,
    getMeta,
    setMeta,
    exportAllData,
    importAllData
  };
})(window);
