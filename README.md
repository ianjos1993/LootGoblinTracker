<p align="center">
  <img src="dashboard/goblin-icon.png" alt="LootGoblin Tracker" width="96" height="96" />
</p>

**Guia em português brasileiro:** [instalação, uso e solução de problemas](GUIA-PT-BR.md).

### Импорт прогресса в 1.3.3

В портативную версию входят Python и каталог. В настройках на игровом ПК нажмите **Подключить сохранения** для первого импорта зашифрованного слота. При наличии локальной настройки Save Garage этот шаг можно пропустить. Трекер работает с копией последнего сюжетного сохранения. Для обновления прогресса после покупки дождитесь сохранения игры. Точки магазинов и просмотр товара не подтверждают владение уникальным вариантом. Задания без известных названий показаны по идентификатору. Автоматически отмечаются только достижения с проверяемыми условиями.

Трекер проверяет сохранения при запуске и каждые 5 секунд. Новый профиль создаётся без автоматических отметок. Включите **Синхронизация с игрой**, чтобы загрузить текущий прогресс. Для отдельного прохождения выберите нужную папку сохранений до включения синхронизации. Переключение профиля само по себе не переключает игровой слот.

Уникальное оружие сверяется с инвентарём. Для машин автоматически распознаются базовые модели. Конкретные варианты Standout отмечайте вручную. Экспорт JSON включает распознанные отметки и ручные поправки.

Based on Save Garage by NotHGM (https://github.com/NotHGM/save-garage)

Это независимая версия с изменениями LootGoblin Tracker. Условия и исходники движка входят в архив. Для сборки портативной версии сначала выполните `scripts/prepare-python.ps1`.

<h1 align="center">LootGoblin Tracker — 100% Auto-Tracker &amp; Interactive Map for VODKA &amp; LARPCity</h1>

<p align="center">
  <a href="#english">English</a> • <a href="#русский">Русский</a> • <a href="https://github.com/Matotoru/LootGoblinTracker/releases/latest">Download Latest Release</a>
</p>

---

<a id="english"></a>

## English

Local **100% completion auto-tracker** and interactive **HiDPI Leonida map** for **VODKA** &amp; **LARPCity** — zero CLI required.

### Quick Start

1. Download **`LootGoblinTracker-Portable.zip`** from **[Releases](https://github.com/Matotoru/LootGoblinTracker/releases/latest)** and extract the folder anywhere (Node.js is already bundled; do not run `.exe` from inside the ZIP).
2. Launch **`LootGoblinTracker.exe`**:
   - The map opens automatically in your browser (`http://127.0.0.1:8080/`).
   - A purple goblin icon sits cleanly in the Windows system tray near the clock (left-click opens the map, right-click opens menu/exit).
3. Click **`⚙ Setup`** in the top-right corner of the map:
   - Choose your runtime: **`VODKA (mods\)`** or **`LARPCity (Larp\bin\)`**.
   - Use **`Browse…`** (instant in-app folder picker) to select your **VODKA** (`vodka.exe`) or **LARPCity** (`Larp\` / `Larp\bin\`) folder and your **Saves** folder (`data\7952987A` or `%LOCALAPPDATA%\larp\data\7952987A`).
   - Click **`Save Paths`** → **`Install Plugin`**. After initial setup, future updates automatically sync `auto_tracker.asi` and native tables when the game isn't running!
4. Launch the game through VODKA or LARPCity (`series-x.cmd` / `series-s.cmd`) — once you load into the world, your player position and found items sync automatically.

### Key Features

- **Smooth GPU-Optimized Leonida Map:** Single-Canvas 2× Retina Sprite-Atlas marker renderer (`28px` spatial hit-grid, zero DOM pin thrashing or edge pop-in) + 180-tile LRU cache (`Day` / `Night`), `Hide Found` toggle, smooth auto-centering popups, and crisp `14×14 px` player dot.
- **Full Auto-Tracking (`auto_tracker.asi` + read-only save watcher):**
  - **35 official 100% completion thresholds** with real completion weights, **4 Extended Tabs** (`Challenges`, `Trophies`, `Animals`, `Side Missions`), and full **Vehicles** (600+ Base & Standout across 16 classes) & **Weapons** (200+ Unique & Standard Issue) compendiums.
  - **1,360** collectible hashes (including individual Collectible Card sets, Meteorites, Style Magazines, Kenton's Treasures, Doubloons, Wyman cars, and more).
  - **Illegal Operations (`40/40`)** with a hybrid **`KEY VALUABLES`** HUD inside each hideout card: previews safes, luxury watches, standout vehicles, and unique/legendary weapons, syncs live with save slots, and lets you toggle or jump straight to each valuable.
  - **Robberies, Standout Vehicles (`16` vehicle classes), Random Events** (transient script thread detector), plus separate **`Kitty Litter Labs`** and **`Skunk Ape Effigies (Kirk's)`** filters.
- **GPS и карта.** Кнопка `📍 Waypoint` задаёт цель в игре. Метка трекера исчезает в радиусе 20 м. Можно планировать маршрут, ставить заметки правой кнопкой мыши и отключать след игрока. Выбранные фильтры и настройка следа сохраняются для каждого профиля в текущем браузере.
- **Плейлисты.** В строке `Unique Playlists Completed` выберите число завершённых плейлистов из игры. Найденные плакаты отмечаются на карте отдельно. Сброс ручных отметок отменяет этот выбор.
- **Local In-App Self-Updater & One-Click Data Updater:** **`⬆ Update`** downloads & verifies releases via SHA-256 right inside the dashboard (preserving configs & progress) with an optional Beta Update Channel toggle, **`Auto-Sync`** keeps `auto_tracker.asi` updated automatically, and **`↻ Update Map Data`** pulls upstream map updates directly from GitHub.
- **Bilingual UI (`EN / RU`), Mobile Layout & Streamer OBS `/overlay`:** Full interface translation, quick filter presets, multi-profile save switching, responsive mobile view, LAN QR second-screen mode, and transparent **`/overlay`** widget for OBS/streamers.

### Building from Source

Requirements: Node.js 20+, Python 3.10+, and Visual Studio Build Tools (`cl.exe` / `rc.exe` for the launcher and C++ plugin).

```powershell
# Install server dependencies and run tests
cd server
npm install
node --test test/*.test.js

# Build Win32 launcher (LootGoblinTracker.exe)
..\launcher\build_launcher.ps1

# Build portable release archive (dist\LootGoblinTracker-Portable.zip)
..\scripts\build-release.ps1
```

### Credits & Resources Used

Huge thanks to the authors and contributors of the open-source projects, databases, and tools that made this tracker possible (each third-party component retains its original license):

#### Contributors
- **[Matotoru](https://github.com/Matotoru)** — Project creator, direction, testing, and release maintainer.
- **Antigravity** *(Google DeepMind)* — AI co-author & engineering assistant (architecture, C++ plugin, backend, UI, and testing).

#### Runtime & Modding Infrastructure
- **[skuza-oss/vodka](https://github.com/skuza-oss/vodka)** — Xbox-to-PC runtime launcher & environment (`vodka.exe`, XGameSave container format).
- **[modpapi/scripthook-vi](https://github.com/modpapi/scripthook-vi)** — ScriptHook VI native plugin host (`shvi`, `.asi` loading, `native_call` runtime API).
- **[letilav0/VISE](https://github.com/letilav0/VISE)** — Vice Script Engine (Luau script engine & text label tooling).
- **[0x000NULL/vicehook](https://github.com/0x000NULL/vicehook)** — Reverse-engineering / hook research reference.
- **[OnlyMoisties](https://github.com/OnlyMoisties)** — Native definitions & hashes database reference.
- **[liam-mcelhaney122](https://github.com/liam-mcelhaney122)** — Modding SDK headers & reference utilities.

#### Map, Save Parser & Community Data
- **[NotHGM/save-garage](https://github.com/NotHGM/save-garage)** *(GPL v3 + NOTICE)* — HiDPI Leonida vector map engine (`minimap.bin` / `world.bin` / `paint.js`), `places.json`, read-only ASAV/JSAV save parser, and research modules (`gangs.py`, `collectibles2.py`, `carddata.py`, `itemcatalog.py`).
- **[NotHGM](https://github.com/NotHGM)** — Save hash database (collectibles, items, gang operations, and stat screen tables).
- **[fbritoferreira](https://github.com/fbritoferreira)** — Enriched map locations, screenshots, descriptions, unique weapons, easter eggs, random events, and live data-updater feed.
- **[duanhesen](https://github.com/duanhesen)** — Leonida map coordinates and POI dataset reference.
- **[phatnguyen-v1/totk-progress](https://github.com/phatnguyen-v1/totk-progress)** — Inspiration for the zero-CLI auto-launching browser tracker UX.

#### Libraries & Tooling
- **[Leaflet](https://leafletjs.com/)** (`v1.9.4`) — Interactive map rendering (`L.CRS.Simple` + canvas vector layer).
- **[Node.js](https://nodejs.org/)** & **[ws](https://github.com/websockets/ws)** — Local HTTP/WebSocket/UDP telemetry server.

### Contributing

Contributions, bug reports, missing hashes/coordinates, and PRs are welcome!
- **Bug reports:** Open an Issue and attach the output of **`Run Diagnostics`** from **`⚙ VODKA Setup`** (or `scripts\diagnose.ps1`) plus your VODKA/OS details.
- **Pull requests:** Fork the repository, create a feature branch, run `node --test server/test/*.test.js` before submitting, and keep changes focused.

---

<a id="русский"></a>

## Русский

Локальный автотрекер прогресса на **100%** и интерактивная **HiDPI-карта Леониды** для **VODKA** и **LARPCity** без командной строки.

### Быстрый старт

1. Скачайте **`LootGoblinTracker-Portable.zip`** со страницы **[Releases](https://github.com/Matotoru/LootGoblinTracker/releases/latest)** и распакуйте архив в любую папку (Node.js уже встроен; не запускайте `.exe` прямо из ZIP).
2. Запустите **`LootGoblinTracker.exe`**:
   - Карта автоматически откроется в браузере (`http://127.0.0.1:8080/`).
   - Значок фиолетового гоблина появится в системном трее возле часов (не захламляя панель задач: ЛКМ — открыть карту, ПКМ — меню/выход).
3. Нажмите **`⚙ Setup`** в правом верхнем углу карты:
   - Выберите нужный рантайм: **`VODKA (mods\)`** или **`LARPCity (Larp\bin\)`**.
   - Через **`Browse…`** (встроенный выбор папок) укажите папку с **VODKA** (`vodka.exe`) или **LARPCity** (`Larp\` / `Larp\bin\`) и папку сейвов (`data\7952987A` или `%LOCALAPPDATA%\larp\data\7952987A`).
   - Нажмите **`Save Paths`** → **`Install Plugin`**. После первой установки плагин `auto_tracker.asi` и таблицы нативов обновляются автоматически!
4. Запустите игру через VODKA или LARPCity (`series-x.cmd` / `series-s.cmd`) — после входа в мир позиция игрока и найденные предметы начнут отмечаться автоматически.

### Основные возможности

- **Быстрая карта Леониды (оптимизация GPU):** единый 2× Retina `<canvas>`-слой маркеров со спрайт-атласом и пространственной сеткой кликов (без подгрузки точек с краёв и пересоздания тысяч SVG) + LRU-кэш на `180` тайлов (`Day` и `Night`), автоцентрирование карточек, точка игрока (`14×14 px`) и фильтр `Hide Found`.
- **Полный автотрекер (`auto_tracker.asi` + read-only парсер сейвов):**
  - **Все 35 официальных целей прогресса на 100%**, **4 расширенных вкладки** (`Challenges`, `Trophies`, `Animals`, `Side Missions`) и полные каталоги **Vehicles** (`600+` базовых и стендаут-авто по **16 классам**) и **Weapons** (`200+` уникальных и обычных стволов).
  - **1 360** коллекционных хэшей (коллекционные карточки по сетам, метеориты, журналы стиля, сокровища Кентона, дублоны, машины Уаймана и др.).
  - **Illegal Operations (`40/40`)** с блоком **`KEY VALUABLES`** в карточке логова: предпросмотр сейфов, часов, уникальных авто и оружия, живая синхронизация со слотами сейва и переход к ценности.
  - **Ограбления, стендаут-автомобили по классам, рандомные ивенты** и раздельные фильтры **`Kitty Litter Labs`** и **`Skunk Ape Effigies (Kirk's)`**.
- **GPS-вейпоинты в игру и планировщик маршрута:** кнопка **`📍 Waypoint`** в карточке любой точки ставит метку прямо на внутриигровую карту и мини-радар; также доступны планировщик маршрута, заметки на карте (`ПКМ`) и визуальный **Туман войны** (52 региона).
- **Локальное автообновление трекера и плагина:** кнопка **`⬆ Update`** скачивает и проверяет SHA-256 архива прямо внутри приложения (сохраняя настройки и прогресс) с поддержкой бета-канала, трекер сам обновляет установленный `.asi`-плагин, а **`↻ Update Map Data`** подтягивает свежие точки карты с GitHub.
- **Языки `EN / RU`, мобильная версия и OBS-виджет `/overlay`:** переключение языка, быстрые пресеты фильтров, профили сохранений, адаптивный мобильный режим, QR-код для второго экрана и прозрачный виджет `/overlay` для OBS.

### Сборка из исходников

Требования: Node.js 20+, Python 3.10+ и Visual Studio Build Tools (`cl.exe` / `rc.exe` для лаунчера и C++-плагина).

```powershell
# Установка зависимостей сервера и запуск тестов
cd server
npm install
node --test test/*.test.js

# Сборка Win32 лаунчера (LootGoblinTracker.exe)
..\launcher\build_launcher.ps1

# Сборка портативного релиза в dist\LootGoblinTracker-Portable.zip
..\scripts\build-release.ps1
```

### Использованные ресурсы и благодарности

Огромная благодарность авторам и контрибьюторам открытых проектов, баз данных и инструментов, без которых этот трекер был бы невозможен (все сторонние компоненты сохраняют свои оригинальные лицензии):

#### Авторы и контрибьюторы
- **[Matotoru](https://github.com/Matotoru)** — создатель проекта, идеи, тестирование и публикация релизов.
- **Antigravity** *(Google DeepMind)* — AI-соавтор разработки (архитектура, C++-плагин, бэкенд, интерфейс и тестирование).

#### Среда запуска и моддинг-инфраструктура
- **[skuza-oss/vodka](https://github.com/skuza-oss/vodka)** — лаунчер и среда запуска (`vodka.exe`, формат контейнеров сохранений XGameSave).
- **[modpapi/scripthook-vi](https://github.com/modpapi/scripthook-vi)** — хост нативных `.asi`-плагинов ScriptHook VI (`shvi`, `native_call`).
- **[letilav0/VISE](https://github.com/letilav0/VISE)** — Vice Script Engine (Luau-движок и утилиты текстовых меток).
- **[0x000NULL/vicehook](https://github.com/0x000NULL/vicehook)** — референс по хукам и реверс-инжинирингу.
- **[OnlyMoisties](https://github.com/OnlyMoisties)** — база нативов и их хэшей.
- **[liam-mcelhaney122](https://github.com/liam-mcelhaney122)** — SDK-заголовки и материалы для моддинга.

#### Карта, парсер сейвов и данные сообщества
- **[NotHGM/save-garage](https://github.com/NotHGM/save-garage)** *(GPL v3 + NOTICE)* — HiDPI векторный движок карты Леониды (`minimap.bin` / `world.bin` / `paint.js`), `places.json`, read-only парсер сейвов ASAV/JSAV и исследовательские модули (`gangs.py`, `collectibles2.py`, `carddata.py`, `itemcatalog.py`).
- **[NotHGM](https://github.com/NotHGM)** — база хэшей (коллектиблсы, предметы, операции банд, таблицы статистики).
- **[fbritoferreira](https://github.com/fbritoferreira)** — скриншоты, описания, уникальное оружие, пасхалки, рандомные ивенты и источник для кнопки автообновления данных карты.
- **[duanhesen](https://github.com/duanhesen)** — координаты и датасеты точек Леониды.
- **[phatnguyen-v1/totk-progress](https://github.com/phatnguyen-v1/totk-progress)** — идея автозапуска локального сервера и автоматического открытия карты в браузере без консоли.

#### Библиотеки и стек
- **[Leaflet](https://leafletjs.com/)** (`v1.9.4`) — движок интерактивной карты (`L.CRS.Simple` + векторный canvas-слой).
- **[Node.js](https://nodejs.org/)** и **[ws](https://github.com/websockets/ws)** — локальный HTTP/WebSocket/UDP-сервер телеметрии.

### Участие в разработке (Contributing)

Будем рады багрепортам, недостающим хэшам/координатам и Pull Request'ам!
- **Багрепорты:** создавайте Issue и прикладывайте отчёт **`Run Diagnostics`** из **`⚙ VODKA Setup`** (или вывода `scripts\diagnose.ps1`).
- **Pull Request'ы:** делайте форк, создавайте отдельную ветку, прогоняйте `node --test server/test/*.test.js` перед отправкой и держите изменения аккуратными и сфокусированными.
