<p align="center">
  <img src="dashboard/goblin-icon.png" alt="" width="88" height="88">
</p>

# LootGoblin Tracker

**English** · [Português (Brasil)](GUIA-PT-BR.md) · [Русский](README.ru.md)

An interactive map of Leonida and a progress tracker for GTA VI on Windows with **VODKA** or **LARPCity**. See your position, find missing collectibles and send a destination to the in-game GPS. If you’re partway through a playthrough, the tracker can read your existing story save.

[**Download the stable release**](https://github.com/Matotoru/LootGoblinTracker/releases/latest) · [Try the beta](https://github.com/Matotoru/LootGoblinTracker/releases/tag/v1.3.5-beta.1) · [Report a problem](https://github.com/Matotoru/LootGoblinTracker/issues)

## First launch

1. Close the game. Download **LootGoblinTracker-Portable.zip** from the release assets and extract the entire archive. Node.js and Python are included.
2. Run **LootGoblinTracker.exe**. The map opens in your browser. You can reopen it from the purple goblin icon in the Windows system tray or at [127.0.0.1:8080](http://127.0.0.1:8080/).
3. Open **Setup** on the gaming PC. Choose your runtime and use **Browse…** to select the folders below. Check the detected save folder, especially if you have multiple installations.
4. Click **Save Paths**, then **Install Plugin** for your runtime. For encrypted saves, select **Connect save import** and confirm the download of the save reader data. The tracker reads saves locally without modifying them.
5. Enable **Game sync** for the selected profile. Start the game and load your story. Your position should appear on the map.

| Runtime | Installation folder | Typical save folder |
| --- | --- | --- |
| VODKA | Folder containing `vodka.exe` | `data\7952987A` under the game folder |
| LARPCity | `Larp` or `Larp\bin` | `%LOCALAPPDATA%\larp\data\7952987A` |

## What counts automatically?

| When | What the tracker records |
| --- | --- |
| During play | The plugin reports player position, supported pickups and recognized base vehicles you drive. Walking past a marker does not mark it as found. |
| After a save | The tracker checks for the most recently written story save at startup and every five seconds. It imports supported discoveries and activities, including items the plugin cannot report live. Progress from different story slots is kept separate. |
| By hand | You can correct individual marks and track locations without a confirmed game ID. Enter the number of completed playlists separately from the posters you found. |

**Standout vehicles** count when a known variant appears in the saved vehicle collection or garage. A car already listed in the collection does not need to stay in the garage. Driving the base model alone does not unlock its Standout variants.

**Discovery and ownership** are tracked separately. Seeing a unique weapon in a shop does not by itself confirm ownership. The 35 completion goals have their own requirements, so the number of entries in a catalog can differ from the number that counts toward 100%.

### Stable and beta

**Stable 1.3.4** checks 1,360 collectible IDs during play. **[Beta 1.3.5-beta.1](https://github.com/Matotoru/LootGoblinTracker/releases/tag/v1.3.5-beta.1)** checks 1,608 in roughly one second per full pass. A pickup appears before saving only if the game updates its individual counter. Live detection is still being tested.

The beta also adds **Game collection** above the checklist. It lists people, animals, vehicles, weapons and equipment discovered in the latest story save. Entries with no known name show their ID.

## Using the tracker

- **Map and GPS** — Search by name, filter categories, plan a route, hide found items or turn off the player trail. Open a marker and select **Waypoint** to set a removable GPS destination. The tracker clears it within 20 metres. Right-click the map to add a note.
- **Checklist** — Browse collectibles, vehicles, gang operations, robberies, weapons, challenges, trophies, animals and side missions. Jump to the map from entries with known locations. Hideout cards also list valuables.
- **Profiles and backups** — Filters and trail settings are remembered per profile in the current browser. Use **Export JSON** before changing browsers and **Import JSON** in the destination profile. **Reset Manual** clears manual corrections and the playlist count while keeping automatic progress.
- **Phone and OBS** — Select **Phone** to view the map and progress on your local network. Opening this panel sends the local tracker URL to QRServer to generate the QR code. Use the gaming PC for GPS, calibration and setup. For an OBS browser source, use [the transparent overlay](http://127.0.0.1:8080/overlay).
- **Updates** — In **Setup**, use **Check Updates** for the application and **Update Map Data** for locations and catalog data. Enable **Beta Update Notifications** to see prereleases.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The map opens but the player is missing | Check the selected runtime and installation folder. Close the game, reinstall the plugin and restart the game. |
| Existing progress is missing | Check **Game sync**, the save folder and the import status in **Setup**. If the save is encrypted, connect save import. |
| A pickup hasn’t appeared | Make a story save, wait for the next check and look in the catalog. A known item may still lack a confirmed map location. |

If the problem persists, run **Setup → Run Diagnostics** and [open an issue](https://github.com/Matotoru/LootGoblinTracker/issues/new). Include your tracker version, runtime, steps to reproduce and the relevant diagnostic lines. Remove private paths and never attach keys or saves.

## Development

The portable ZIP is the complete player distribution. A source checkout omits third-party data, SDKs and runtime binaries. For a local development setup, review the inputs in the [packaging script](scripts/build-release.ps1) and the [plugin build](plugin/cpp/build.ps1). Install server dependencies with `npm ci --prefix server`. With the data and tools in place, run `node --test server/test/*.test.js` and `node scripts/qa-isolated.js` from the repository root.

The Windows build uses Visual Studio for the [launcher](launcher/build_launcher.ps1) and plugin. [Prepare embedded Python](scripts/prepare-python.ps1) before packaging. The archive also requires the ScriptHook VI runtime files listed in the packaging script.

## Credits and sources

[Matotoru](https://github.com/Matotoru) created and maintains LootGoblin Tracker. Antigravity and Codex assisted with development and testing.

Based on Save Garage by NotHGM (https://github.com/NotHGM/save-garage)

LootGoblin Tracker includes an unofficial, independently modified version of Save Garage for map rendering and save reading. Its license and notices are included in the portable archive.

- **Map and game data** — [Open GTA 6 Map](https://github.com/fbritoferreira/gta6), [GTA 6 Hash Database](https://github.com/NotHGM/gta6-hash-database), [duanhesen](https://github.com/duanhesen).
- **Runtime and plugin tools** — [VODKA](https://github.com/skuza-oss/vodka), [ScriptHook VI](https://github.com/modpapi/scripthook-vi), [VISE](https://github.com/letilav0/VISE), [ViceHook](https://github.com/0x000NULL/vicehook), [OnlyMoisties](https://github.com/OnlyMoisties), [liam-mcelhaney122](https://github.com/liam-mcelhaney122).
- **Browser interface and local server** — [Leaflet](https://leafletjs.com/), [Node.js](https://nodejs.org/), [ws](https://github.com/websockets/ws). The browser launch workflow was inspired by [phatnguyen-v1](https://github.com/phatnguyen-v1/totk-progress).
