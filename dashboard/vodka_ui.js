/* Zero-CLI VODKA Setup, Diagnostics, ViceTrace, Mock Toggle & Companion Phone UI */
(() => {
  'use strict';

  let currentRuntimeMode = 'vodka';
  let savedDirectory = '';
  let mockRunning = false;

  function tr(key, fallback, params) {
    return window.LootI18n?.t(key, fallback, params) || fallback;
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && !data.error) {
      data.error = `HTTP ${res.status}`;
    }
    return { ok: res.ok, data };
  }

  function setOutput(text, isError = false) {
    const el = document.getElementById('vodka-output');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-error', Boolean(isError));
    el.classList.remove('hidden');
  }

  function applyRuntimeModeUI(mode) {
    currentRuntimeMode = mode === 'larpcity' ? 'larpcity' : 'vodka';
    document.querySelectorAll('#runtime-mode-switcher [data-runtime-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-runtime-mode') === currentRuntimeMode);
    });
    const labelEl = document.getElementById('label-runtime-dir');
    const vodkaInput = document.getElementById('input-vodka-dir');
    const saveInput = document.getElementById('input-save-dir');
    const deployBtn = document.getElementById('btn-vodka-deploy');

    if (currentRuntimeMode === 'larpcity') {
      if (labelEl) labelEl.textContent = tr('larp_folder', 'Pasta do LARPCity (contém Larp\\ ou Larp\\bin\\ com larp.exe)');
      if (vodkaInput) vodkaInput.placeholder = tr('larp_folder_placeholder', 'C:\\Games\\Larp (ou Larp\\bin)');
      if (saveInput) saveInput.placeholder = '%LOCALAPPDATA%\\larp\\data\\7952987A';
      if (deployBtn) deployBtn.textContent = tr('install_plugin_larp', 'Instalar plugin no LARPCity');
    } else {
      if (labelEl) labelEl.textContent = tr('vodka_folder', 'Pasta do VODKA (contém vodka.exe e mods\\)');
      if (vodkaInput) vodkaInput.placeholder = 'C:\\Games\\VODKA';
      if (saveInput) saveInput.placeholder = 'C:\\Games\\VODKA\\data\\7952987A';
      if (deployBtn) deployBtn.textContent = tr('install_plugin_vodka', 'Instalar plugin no VODKA');
    }
  }

  function renderBadges(detected, pluginSync = null) {
    const host = document.getElementById('vodka-status-pills');
    if (!host || !detected) return;
    const isLarp = (detected.runtimeMode || currentRuntimeMode) === 'larpcity';
    const lockedPending = Boolean(pluginSync && pluginSync.status === 'locked');
    const asiWarnText = detected.asiInstalled && detected.pluginOutdated
      ? (lockedPending ? tr('pending_close_game', 'Atualização pendente (feche o jogo)') : tr('outdated_install_plugin', 'Desatualizado — clique em Instalar plugin!'))
      : undefined;
    const pills = isLarp
      ? [
          { label: 'larp.exe', ok: detected.larpExeExists },
          { label: 'xinput1_4.dll', ok: detected.proxyDllInstalled },
          { label: 'ScriptHookVI.dll', ok: detected.shviDllInstalled },
          { label: 'auto_tracker.asi', ok: detected.asiInstalled && !detected.pluginOutdated, warnText: asiWarnText },
        ]
      : [
          { label: 'vodka.exe', ok: detected.vodkaExeExists },
          { label: 'ScriptHookVI.dll', ok: detected.shviDllInstalled },
          { label: 'auto_tracker.asi', ok: detected.asiInstalled && !detected.pluginOutdated, warnText: asiWarnText },
          { label: 'VISE .luau', ok: detected.viseInstalled },
          { label: 'LARP_NO_MODS', ok: !detected.larpNoMods, warnText: detected.larpNoMods ? 'BLOCKED (=1)' : 'OK' },
        ];
    host.innerHTML = pills
      .map(
        (p) =>
          `<span class="status-pill ${p.ok ? 'pill-ok' : 'pill-warn'}">${p.label}: <strong>${
            p.warnText || (p.ok ? tr('ready', 'Ready') : tr('not_installed', 'Not installed'))
          }</strong></span>`
      )
      .join('');
  }

  function updateMockButton(running) {
    const btn = document.getElementById('btn-mock-toggle');
    if (!btn) return;
    mockRunning = Boolean(running);
    btn.classList.toggle('btn-demo-active', Boolean(running));
    btn.textContent = running ? tr('stop_demo', '■ Stop Demo') : tr('btn_demo', '▶ Demo');
    btn.title = running
      ? tr('stop_demo_title', 'Stop simulated Leonida player telemetry')
      : tr('start_demo_title', 'Iniciar telemetria simulada do jogador (teste sem abrir o jogo)');
  }

  function showSaveStatus(status) {
    const label = document.getElementById('save-import-status');
    if (label) label.textContent = window.LootI18n.t('save_' + (status || 'waiting'));
  }

  async function refreshVodkaConfig() {
    const { ok, data } = await apiJson('/api/vodka/config');
    if (!ok) return null;
    showSaveStatus(data.importStatus);
    const det = data.detected || {};
    const vodkaInput = document.getElementById('input-vodka-dir');
    const gameInput = document.getElementById('input-game-dir');
    const saveInput = document.getElementById('input-save-dir');

    if (vodkaInput && !vodkaInput.value) vodkaInput.value = det.vodkaDir || '';
    if (gameInput && !gameInput.value) gameInput.value = det.gameDir || '';
    savedDirectory = det.saveDir || '';
    if (saveInput && !saveInput.value) saveInput.value = savedDirectory;

    applyRuntimeModeUI(det.runtimeMode || 'vodka');
    renderBadges(det, data.pluginSync || null);
    updateMockButton(Boolean(data.mockRunning));
    const betaChk = document.getElementById('chk-beta-updates');
    if (betaChk && data.config) {
      betaChk.checked = Boolean(data.config.betaChannel);
    }
    const obsInput = document.getElementById('obs-overlay-url');
    if (obsInput) {
      obsInput.value = `${window.location.origin}/overlay`;
    }
    return data;
  }

  async function openPhoneModal() {
    const modal = document.getElementById('qr-modal');
    if (!modal) return;
    modal.classList.remove('hidden');

    const { ok, data } = await apiJson('/api/network');
    const urlEl = document.getElementById('phone-lan-url');
    const listEl = document.getElementById('phone-lan-list');
    const qrImg = document.getElementById('phone-qr-img');
    if (!ok) return;

    const primary = data.primaryLanUrl || data.localUrl || window.location.href;
    if (urlEl) {
      urlEl.textContent = primary;
      urlEl.href = primary;
    }
    if (qrImg) {
      qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&bgcolor=0b0e17&color=00f0ff&data=${encodeURIComponent(
        primary
      )}`;
    }
    if (listEl) {
      listEl.textContent = '';
      const appendItem = (urlText, labelText) => {
        const li = document.createElement('li');
        const code = document.createElement('code');
        code.textContent = urlText || '';
        const span = document.createElement('span');
        span.className = 'muted';
        span.textContent = ` (${labelText})`;
        li.append(code, span);
        listEl.appendChild(li);
      };
      if (Array.isArray(data.lan) && data.lan.length > 0) {
        for (const item of data.lan) {
          appendItem(item.url, item.iface || 'Rede local');
        }
      } else {
        appendItem(data.localUrl, 'somente neste computador');
      }
    }
  }

  function initVodkaUI() {
    if (!['localhost', '127.0.0.1'].includes(window.location.hostname)) return;
    document.getElementById('btn-connect-saves')?.addEventListener('click', async event => {
      if (!window.confirm(window.LootI18n.t('save_consent'))) return;
      const button = event.currentTarget;
      button.disabled = true;
      showSaveStatus('loading');
      try {
        const { ok, data } = await apiJson('/api/saves/connect', {
          method: 'POST', headers: { 'X-Save-Import': 'connect' }
        });
        showSaveStatus(ok && data.ok ? data.importStatus : 'error');
      } catch {
        showSaveStatus('error');
      } finally {
        button.disabled = false;
      }
    });
    const setupBtn = document.getElementById('btn-vodka-setup');
    const setupModal = document.getElementById('vodka-modal');
    const setupClose = document.getElementById('btn-vodka-close');
    const phoneBtn = document.getElementById('btn-phone-qr');
    const phoneModal = document.getElementById('qr-modal');
    const phoneClose = document.getElementById('btn-qr-close');
    const mockBtn = document.getElementById('btn-mock-toggle');

    if (setupBtn && setupModal) {
      setupBtn.addEventListener('click', () => {
        setupModal.classList.remove('hidden');
        const reqMode = currentRuntimeMode;
        refreshVodkaConfig().then(() => {
          if (currentRuntimeMode !== reqMode) {
            applyRuntimeModeUI(currentRuntimeMode);
          }
        });
      });
    }
    if (setupClose && setupModal) {
      setupClose.addEventListener('click', () => setupModal.classList.add('hidden'));
    }
    if (setupModal) {
      setupModal.addEventListener('click', (e) => {
        if (e.target === setupModal) setupModal.classList.add('hidden');
      });
    }

    if (phoneBtn) {
      phoneBtn.addEventListener('click', openPhoneModal);
    }
    if (phoneClose && phoneModal) {
      phoneClose.addEventListener('click', () => phoneModal.classList.add('hidden'));
    }
    if (phoneModal) {
      phoneModal.addEventListener('click', (e) => {
        if (e.target === phoneModal) phoneModal.classList.add('hidden');
      });
    }

    const copyUrlBtn = document.getElementById('btn-copy-lan-url');
    if (copyUrlBtn) {
      copyUrlBtn.addEventListener('click', async () => {
        const urlEl = document.getElementById('phone-lan-url');
        if (!urlEl || !urlEl.textContent) return;
        try {
          await navigator.clipboard.writeText(urlEl.textContent);
          copyUrlBtn.textContent = 'Copied!';
          setTimeout(() => {
            copyUrlBtn.textContent = 'Copy URL';
          }, 1500);
        } catch {
          // ignore
        }
      });
    }

    // Instant In-App Folder Picker + optional native Windows Dialog
    let fpState = {
      targetId: '',
      title: 'Select Folder',
      currentDir: '',
      parentDir: '',
    };

    const fpModal = document.getElementById('folder-picker-modal');
    const fpTitle = document.getElementById('folder-picker-title');
    const fpDrives = document.getElementById('fp-drives');
    const fpPathInput = document.getElementById('fp-path-input');
    const fpCurrentBadges = document.getElementById('fp-current-badges');
    const fpList = document.getElementById('fp-list');
    const fpUpBtn = document.getElementById('btn-fp-up');

    async function loadFolderPickerDir(dirPath) {
      if (!fpList) return;
      fpList.innerHTML = '<div class="empty-hint">Loading folders…</div>';
      const q = dirPath ? `?dir=${encodeURIComponent(dirPath)}` : '';
      const { ok, data } = await apiJson(`/api/vodka/list-dirs${q}`);
      if (!ok || !data || !data.ok) {
        fpList.innerHTML = `<div class="empty-hint">Failed to open path: ${(data && data.error) || 'Error'}</div>`;
        return;
      }
      fpState.currentDir = data.currentDir || '';
      fpState.parentDir = data.parentDir || '';
      if (fpPathInput) fpPathInput.value = fpState.currentDir;
      if (fpUpBtn) fpUpBtn.disabled = !fpState.parentDir;

      if (fpDrives) {
        const items = [
          ...(data.drives || []).map((d) => ({ label: `💾 ${d}`, path: d })),
          ...(data.shortcuts || []).map((s) => ({ label: `★ ${s.label}`, path: s.path })),
        ];
        fpDrives.innerHTML = '';
        for (const it of items) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `fp-drive-chip${fpState.currentDir.toLowerCase() === it.path.toLowerCase() ? ' is-active' : ''}`;
          b.textContent = it.label;
          b.addEventListener('click', () => loadFolderPickerDir(it.path));
          fpDrives.appendChild(b);
        }
      }

      if (fpCurrentBadges) {
        const badges = Array.isArray(data.currentBadges) ? data.currentBadges : [];
        fpCurrentBadges.innerHTML = badges.length
          ? badges.map((b) => `<span class="fp-badge">✓ ${b} detected here</span>`).join('')
          : '<span class="muted" style="font-size:11px;">Open a folder or click "Select This Folder" to use the current path.</span>';
      }

      const dirs = Array.isArray(data.dirs) ? data.dirs : [];
      if (!dirs.length) {
        fpList.innerHTML = `<div class="empty-hint">${data.error ? `Cannot list folder: ${data.error}` : 'No subfolders inside this directory.'}</div>`;
        return;
      }
      fpList.innerHTML = '';
      for (const d of dirs) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'fp-row';
        const left = document.createElement('span');
        left.className = 'fp-row-name';
        left.textContent = `📁 ${d.name}`;
        row.appendChild(left);
        if (Array.isArray(d.badges) && d.badges.length) {
          const right = document.createElement('span');
          right.className = 'fp-row-badges';
          for (const bg of d.badges) {
            const chip = document.createElement('span');
            chip.className = 'fp-badge';
            chip.textContent = bg;
            right.appendChild(chip);
          }
          row.appendChild(right);
        }
        row.addEventListener('click', () => loadFolderPickerDir(d.path));
        fpList.appendChild(row);
      }
    }

    function openFolderPicker(targetId, title, initialPath) {
      if (!fpModal) return;
      fpState.targetId = targetId;
      fpState.title = title || 'Select Folder';
      if (fpTitle) fpTitle.textContent = fpState.title;
      fpModal.classList.remove('hidden');
      loadFolderPickerDir(initialPath || '');
    }

    function closeFolderPicker() {
      if (fpModal) fpModal.classList.add('hidden');
    }

    document.getElementById('btn-fp-close')?.addEventListener('click', closeFolderPicker);
    document.getElementById('btn-fp-cancel')?.addEventListener('click', closeFolderPicker);
    if (fpModal) {
      fpModal.addEventListener('click', (e) => {
        if (e.target === fpModal) closeFolderPicker();
      });
    }
    fpUpBtn?.addEventListener('click', () => {
      if (fpState.parentDir) loadFolderPickerDir(fpState.parentDir);
    });
    document.getElementById('btn-fp-go')?.addEventListener('click', () => {
      if (fpPathInput) loadFolderPickerDir(fpPathInput.value);
    });
    fpPathInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadFolderPickerDir(fpPathInput.value);
      }
    });
    document.getElementById('btn-fp-select')?.addEventListener('click', () => {
      const input = document.getElementById(fpState.targetId);
      const chosen = (fpPathInput && fpPathInput.value.trim()) || fpState.currentDir;
      if (input && chosen) {
        input.value = chosen;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      closeFolderPicker();
    });
    const nativeBtn = document.getElementById('btn-fp-native');
    nativeBtn?.addEventListener('click', async () => {
      nativeBtn.disabled = true;
      const prev = nativeBtn.textContent;
      nativeBtn.textContent = 'Opening…';
      const { data } = await apiJson('/api/vodka/browse', {
        method: 'POST',
        body: JSON.stringify({ title: fpState.title, initialPath: fpState.currentDir }),
      });
      nativeBtn.disabled = false;
      nativeBtn.textContent = prev;
      if (data && data.path) {
        const input = document.getElementById(fpState.targetId);
        if (input) input.value = data.path;
        closeFolderPicker();
      }
    });

    // Browse buttons open the instant in-app folder picker cleanly
    document.querySelectorAll('[data-browse-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-browse-target');
        const title = btn.getAttribute('data-browse-title') || 'Select folder';
        const input = document.getElementById(targetId);
        openFolderPicker(targetId, title, input ? input.value : '');
      });
    });

    // Runtime mode switcher (VODKA vs LARPCity)
    document.querySelectorAll('#runtime-mode-switcher [data-runtime-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.getAttribute('data-runtime-mode') || 'vodka';
        currentRuntimeMode = nextMode;
        applyRuntimeModeUI(nextMode);
        refreshVodkaConfigBadgesOnly(nextMode);
      });
    });

    async function refreshVodkaConfigBadgesOnly(mode) {
      const { ok, data } = await apiJson('/api/vodka/config', {
        method: 'POST',
        body: JSON.stringify({ runtimeMode: mode }),
      });
      if (ok && data && data.detected) renderBadges(data.detected);
    }

    // Save paths
    const saveBtn = document.getElementById('btn-vodka-save');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        const vodkaDir = document.getElementById('input-vodka-dir')?.value || '';
        const gameDir = document.getElementById('input-game-dir')?.value || '';
        const saveDir = document.getElementById('input-save-dir')?.value || '';
        const { ok, data } = await apiJson('/api/vodka/config', {
          method: 'POST',
          body: JSON.stringify({ runtimeMode: currentRuntimeMode, vodkaDir, gameDir,
            ...(saveDir.trim() || savedDirectory ? {saveDir} : {}) }),
        });
        if (ok) {
          savedDirectory = data.detected.saveDir || '';
          renderBadges(data.detected, data.pluginSync || null);
          const syncNote = data.pluginSync && data.pluginSync.status === 'updated'
            ? ` Auto-updated: ${data.pluginSync.updatedFiles.join(', ')}.`
            : data.pluginSync && data.pluginSync.status === 'locked'
              ? ' Close the game to auto-update auto_tracker.asi.'
              : '';
          setOutput(`Configuration saved (${currentRuntimeMode.toUpperCase()}). Save watcher updated.${syncNote}`);
        } else {
          setOutput(`Failed to save config: ${data.error || 'Unknown error'}`, true);
        }
      });
    }

    // One-click Install Plugin to VODKA or LARPCity
    const deployBtn = document.getElementById('btn-vodka-deploy');
    if (deployBtn) {
      deployBtn.addEventListener('click', async () => {
        const vodkaDir = document.getElementById('input-vodka-dir')?.value || '';
        deployBtn.disabled = true;
        setOutput(`Installing auto_tracker.asi & ScriptHook VI runtime (${currentRuntimeMode.toUpperCase()})…`);
        const { ok, data } = await apiJson('/api/vodka/deploy', {
          method: 'POST',
          body: JSON.stringify({ vodkaDir, runtimeMode: currentRuntimeMode, mode: 'all' }),
        });
        deployBtn.disabled = false;
        if (data && data.env && data.env.detected) {
          renderBadges(data.env.detected);
        }
        setOutput(data.output || data.error || (ok ? 'Plugin installed!' : 'Deploy failed'), !ok || !data.ok);
      });
    }

    // One-click Diagnostics
    const diagBtn = document.getElementById('btn-vodka-diagnose');
    if (diagBtn) {
      diagBtn.addEventListener('click', async () => {
        const vodkaDir = document.getElementById('input-vodka-dir')?.value || '';
        const gameDir = document.getElementById('input-game-dir')?.value || '';
        const saveDir = document.getElementById('input-save-dir')?.value || '';
        diagBtn.disabled = true;
        setOutput(`Running ${currentRuntimeMode.toUpperCase()} preflight & crash-log diagnostics…`);
        const { ok, data } = await apiJson('/api/vodka/diagnose', {
          method: 'POST',
          body: JSON.stringify({ vodkaDir, gameDir, saveDir, runtimeMode: currentRuntimeMode }),
        });
        diagBtn.disabled = false;
        setOutput(data.output || data.error || 'Diagnostics complete.', !ok);
      });
    }

    // One-click Update Map Data (GitHub: fbritoferreira/gta6, save-garage, gta6-hash-database)
    const updateDataBtn = document.getElementById('btn-update-mapdata');
    if (updateDataBtn) {
      updateDataBtn.addEventListener('click', async () => {
        updateDataBtn.disabled = true;
        setOutput('Checking GitHub for latest GTA VI map data, screenshots & hashes…');
        const { ok, data } = await apiJson('/api/data/update', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        updateDataBtn.disabled = false;
        const suffix = data && data.updated ? '\n\nReload the page (Ctrl+F5) to display updated markers.' : '\n\nAll map data is already up to date.';
        setOutput((data.output || data.error || 'Update check complete.') + suffix, !ok);
      });
    }

    // Upload ViceTrace.log right from browser
    const vtInput = document.getElementById('file-vicetrace');
    if (vtInput) {
      vtInput.addEventListener('change', async () => {
        const file = vtInput.files && vtInput.files[0];
        if (!file) return;
        setOutput(`Parsing ${file.name}…`);
        const content = await file.text();
        const { ok, data } = await apiJson('/api/vodka/vicetrace', {
          method: 'POST',
          body: JSON.stringify({ content }),
        });
        vtInput.value = '';
        setOutput(
          data.output || data.error || (ok ? 'ViceTrace.log parsed & pickup natives updated!' : 'Parse failed'),
          !ok || !data.ok
        );
      });
    }

    const checkAppBtn = document.getElementById('btn-check-app-update');
    if (checkAppBtn) {
      checkAppBtn.addEventListener('click', async () => {
        checkAppBtn.disabled = true;
        setOutput('Checking GitHub Releases for LootGoblin Tracker updates…');
        const { ok, data } = await apiJson('/api/app/update-check?force=1');
        checkAppBtn.disabled = false;
        if (!ok || !data) {
          setOutput('Failed to query local update-check endpoint.', true);
          return;
        }
        window.dispatchEvent(new CustomEvent('lootgoblin:recheck-updates', { detail: data }));
        const ch = data.betaChannel ? 'Beta + Stable' : 'Stable Only';
        if (data.error) {
          setOutput(
            `Current version: v${data.currentVersion} (${ch})\nGitHub unreachable: ${data.error}\nReleases: ${data.releaseUrl}`,
            true
          );
        } else if (data.updateAvailable) {
          setOutput(
            `Update available: v${data.latestVersion} (current: v${data.currentVersion}, channel: ${ch})\nClick "⬆ Update" in the top bar to download & install locally.\nRelease: ${data.releaseUrl}`
          );
          if (typeof window.openAppUpdateModal === 'function') {
            window.openAppUpdateModal(data);
          }
        } else {
          setOutput(`Up to date! Installed: v${data.currentVersion} (latest on GitHub: v${data.latestVersion}, channel: ${ch}).`);
        }
      });
    }

    const betaChk = document.getElementById('chk-beta-updates');
    if (betaChk) {
      betaChk.addEventListener('change', async () => {
        const { ok } = await apiJson('/api/vodka/config', {
          method: 'POST',
          body: JSON.stringify({ betaChannel: Boolean(betaChk.checked) }),
        });
        if (ok) {
          setOutput(`Update channel saved: ${betaChk.checked ? 'Beta + Stable' : 'Stable Only'}`);
          window.dispatchEvent(new CustomEvent('lootgoblin:recheck-updates'));
        }
      });
    }

    const copyObsBtn = document.getElementById('btn-copy-obs-url');
    if (copyObsBtn) {
      copyObsBtn.addEventListener('click', () => {
        const obsInput = document.getElementById('obs-overlay-url');
        const val = obsInput ? obsInput.value : `${window.location.origin}/overlay`;
        navigator.clipboard?.writeText(val).catch(() => {});
        const prev = copyObsBtn.textContent;
        copyObsBtn.textContent = 'Copied!';
        setTimeout(() => { copyObsBtn.textContent = prev; }, 1200);
      });
    }

    // One-click Demo (Mock Player) toggle
    if (mockBtn) {
      mockBtn.addEventListener('click', async () => {
        mockBtn.disabled = true;
        const { ok, data } = await apiJson('/api/mock/toggle', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        mockBtn.disabled = false;
        if (ok) {
          updateMockButton(Boolean(data.running));
        }
      });
    }

    // Initial config & mock status sync
    refreshVodkaConfig();
  }

  window.syncVodkaUILanguage = () => {
    applyRuntimeModeUI(currentRuntimeMode);
    updateMockButton(mockRunning);
  };

  document.addEventListener('DOMContentLoaded', initVodkaUI);
})();
