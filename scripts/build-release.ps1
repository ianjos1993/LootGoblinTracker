param(
    [string]$OutputZip = "",
    [bool]$IncludeNode = $true
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputZip) {
    $OutputZip = Join-Path $root "dist\LootGoblinTracker-Portable.zip"
} elseif (-not [System.IO.Path]::IsPathRooted($OutputZip)) {
    $OutputZip = Join-Path $root $OutputZip
}

$distDir = Split-Path -Parent $OutputZip
$stageDir = Join-Path $distDir "LootGoblinTracker-Portable"

function Copy-ItemExact {
    param([string]$RelPath)
    $src = Join-Path $root $RelPath
    if (-not (Test-Path -LiteralPath $src)) {
        throw "Missing required file: $src"
    }
    $dst = Join-Path $stageDir $RelPath
    $dstParent = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dstParent)) {
        New-Item -ItemType Directory -Force -Path $dstParent | Out-Null
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
}

function Copy-DirRecursive {
    param(
        [string]$RelPath,
        [string[]]$ExcludeNames = @('.git', '.github', 'test', 'tests', '__pycache__')
    )
    $srcBase = Join-Path $root $RelPath
    if (-not (Test-Path -LiteralPath $srcBase)) {
        throw "Missing required directory: $srcBase"
    }
    Get-ChildItem -LiteralPath $srcBase -Recurse -File | ForEach-Object {
        $relFromBase = $_.FullName.Substring($srcBase.Length).TrimStart('\', '/')
        $parts = $relFromBase -split '[\\/]'
        $skip = $false
        foreach ($p in $parts) {
            if ($ExcludeNames -contains $p) { $skip = $true; break }
        }
        if ($skip) { return }
        $dst = Join-Path (Join-Path $stageDir $RelPath) $relFromBase
        $dstParent = Split-Path -Parent $dst
        if (-not (Test-Path -LiteralPath $dstParent)) {
            New-Item -ItemType Directory -Force -Path $dstParent | Out-Null
        }
        Copy-Item -LiteralPath $_.FullName -Destination $dst -Force
    }
}

Write-Host "Staging clean portable release in $stageDir ..."
if (Test-Path -LiteralPath $stageDir) {
    Remove-Item -LiteralPath $stageDir -Recurse -Force
}
if (Test-Path -LiteralPath $OutputZip) {
    Remove-Item -LiteralPath $OutputZip -Force
}
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

# 1. Root launcher + bat + optional bundled node.exe
Copy-ItemExact "LootGoblinTracker.exe"
Copy-ItemExact "Start-Tracker.bat"

if ($IncludeNode) {
    $nodeCmd = Get-Command node -ErrorAction Stop
    $nodeSrc = $nodeCmd.Source
    if (-not (Test-Path -LiteralPath $nodeSrc)) {
        throw "Could not locate node.exe at $nodeSrc"
    }
    Copy-Item -LiteralPath $nodeSrc -Destination (Join-Path $stageDir "node.exe") -Force
    Write-Host ("Bundled node.exe: {0:N1} MB" -f ((Get-Item -LiteralPath $nodeSrc).Length / 1MB))
}

# Generate localized user guides
$ptBrGuide = Join-Path $root 'GUIA-PT-BR.md'
if (-not (Test-Path -LiteralPath $ptBrGuide)) { throw "Missing Brazilian Portuguese guide: $ptBrGuide" }
Copy-Item -LiteralPath $ptBrGuide -Destination (Join-Path $stageDir 'GUIA-PT-BR.md') -Force

# Generate clean Russian user guide
$readmeText = @"
LootGoblin Tracker (VODKA & LARPCity) — Инструкция по запуску
=============================================================

Node.js и Python входят в архив.
Based on Save Garage by NotHGM (https://github.com/NotHGM/save-garage)
Это независимая версия с изменениями LootGoblin Tracker. Лицензия и условия находятся в vendor\save-garage.

1. Распакуйте ВСЮ папку из архива куда угодно (например, на рабочий стол или D:\Games\LootGoblinTracker).
   Не запускайте .exe прямо изнутри ZIP!
2. Запустите LootGoblinTracker.exe.
   - Автоматически откроется карта в браузере (http://127.0.0.1:8080/), а иконка фиолетового гоблина появится в трее (возле часов).
3. В окне карты нажмите кнопку "⚙ Setup" (справа сверху):
   - Выберите ваш рантайм: VODKA (mods\) или LARPCity (Larp\bin\).
   - Через "Browse…" укажите папку с VODKA (где лежит vodka.exe) или папку Larp / Larp\bin (где лежит larp.exe).
   - Напротив Saves укажите папку сейвов (data\7952987A или %LOCALAPPDATA%\larp\data\7952987A).
   - Нажмите "Save Paths" -> "Install Plugin to VODKA / LARPCity".
4. Запустите игру через VODKA или LARPCity (series-x.cmd / series-s.cmd).
   - Плагин отслеживает перемещение и новые находки.
5. Если сохранение зашифровано, нажмите «Подключить сохранения» в настройках трекера на игровом ПК.
   Подтвердите загрузку проверенных данных формата. Сохранения остаются на вашем ПК.
   Уже настроенный Save Garage распознаётся автоматически. Трекер читает последний сюжетный слот.
   Проверка сохранения выполняется при запуске и каждые 5 секунд.
   В новом профиле для импорта включите «Синхронизация с игрой».
   Standout засчитываются по известным идентификаторам вариантов в справочнике и гараже.
   После автосохранения прогресс обновляется. Часть достижений отмечается вручную.

По желанию:
- В "⚙ Setup" кнопка "↻ Update Map Data" обновляет точки карты напрямую с GitHub.
- Если что-то не работает, там же нажмите "Run Diagnostics" и скиньте текст отчёта.
"@
[System.IO.File]::WriteAllText((Join-Path $stageDir "README-Инструкция.txt"), $readmeText, [System.Text.UTF8Encoding]::new($true))

# 2. Frontend, scripts
Copy-DirRecursive "dashboard"
Copy-ItemExact "scripts\diagnose.ps1"
Copy-ItemExact "scripts\deploy.ps1"

# 3. Server (excluding personal configs and test directory)
Copy-DirRecursive "server" -ExcludeNames @('__pycache__', 'secrets', '.env', '.env.local', 'keys.json', 'credentials.json', 'test', 'config.json', 'calibration.json', 'update_state.json', '.git')
foreach ($personal in @('server\config.json', 'server\calibration.json', 'server\update_state.json')) {
    $p = Join-Path $stageDir $personal
    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
}

# Include a read-only save reader and a precomputed catalog for machines without Python.
Copy-DirRecursive "runtime\python"
Copy-DirRecursive "vendor\save-garage\engine"
Copy-DirRecursive "vendor\gta6-leonida-map-data\data"
foreach ($notice in @('LICENSE', 'NOTICE', 'CREDITS.md')) {
    Copy-ItemExact "vendor\save-garage\$notice"
}
$reader = Join-Path $stageDir "runtime\python\python.exe"
& $reader -B -c "from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes"
if ($LASTEXITCODE) { throw 'Embedded Python is incomplete' }

# 4. Plugin runtime artifacts
Copy-ItemExact "plugin\build\auto_tracker.asi"
Copy-ItemExact "plugin\cpp\pickup_natives.ini"
Copy-ItemExact "plugin\cpp\pickup_natives.json"
Copy-ItemExact "plugin\vise\auto_tracker.luau"
Copy-ItemExact "plugin\tools\parse_vicetrace.py"

# 5. Bundled ScriptHook VI v0.4.0 runtime (VODKA mods-folder + LARPCity runner proxy) + full native table
Copy-ItemExact "runtime\scripthook-vi\mods-folder\mods\ScriptHookVI.dll"
Copy-ItemExact "runtime\scripthook-vi\mods-folder\mods\shvi\shvi_crash.exe"
Copy-ItemExact "runtime\scripthook-vi\mods-folder\extras\native_table_full.json"
Copy-ItemExact "runtime\scripthook-vi\runner\runner\xinput1_4.dll"

# 6. Minimal vendor runtime datasets (zero .git or source repos)
$vendorFiles = @(
    "vendor\save-garage\ui\map\minimap.bin.gz",
    "vendor\save-garage\ui\map\world.bin.gz",
    "vendor\save-garage\ui\map\land.webp",
    "vendor\save-garage\ui\map\leonida.json",
    "vendor\save-garage\ui\map\places.json",
    "vendor\save-garage\ui\map\places-vehicles.json",
    "vendor\save-garage\ui\map3d\paint.js",
    "vendor\save-garage\ui\map3d\data.js",
    "vendor\gta6-weapons-data\locations.json",
    "vendor\gta6-weapons-data\unique_weapons.json",
    "vendor\gta6-weapons-data\extra_pois.json",
    "vendor\gta6-weapons-data\weaponkit_map.json",
    "vendor\gta6-weapons-data\card_map.json",
    "vendor\gta6-weapons-data\extra_collectibles.json",
    "vendor\gta6-weapons-data\source_choices.json",
    "vendor\gta6-hash-database\data\save\collectibles.tsv",
    "vendor\gta6-hash-database\data\save\vehicle_compendium.tsv",
    "vendor\gta6-hash-database\data\save\gang_operations.tsv",
    "vendor\gta6-hash-database\data\save\robbery_locations.tsv",
    "vendor\gta6-hash-database\data\save\missions_and_tasks.tsv",
    "vendor\gta6-hash-database\data\save\items.tsv",
    "vendor\gta6-hash-database\data\game\vehicles.tsv",
    "vendor\gta6-native-db\names\vehicle_presets.tsv",
    "vendor\gta6-native-db\names\vehicles.tsv"
)
foreach ($vf in $vendorFiles) {
    $vendorSrc = Join-Path $root $vf
    if (Test-Path -LiteralPath $vendorSrc) {
        Copy-ItemExact $vf
    } elseif ($vf -eq "vendor\gta6-native-db\names\vehicle_presets.tsv" -and
        (Test-Path -LiteralPath (Join-Path $root "vendor\gta6-native-db\names\vehicles.tsv"))) {
        Write-Host "Optional preset-name table unavailable; using vehicles.tsv fallback."
    } else {
        $dashboardFallback = Join-Path $root ('dashboard\' + [System.IO.Path]::GetFileName($vf))
        if (Test-Path -LiteralPath $dashboardFallback) {
            $dst = Join-Path $stageDir $vf
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
            Copy-Item -LiteralPath $dashboardFallback -Destination $dst -Force
        } else {
            throw "Missing required runtime dataset: $vendorSrc"
        }
    }
}

$engineDir = (Join-Path $stageDir 'vendor\save-garage\engine').Replace('\', '\\')
$bridgePath = (Join-Path $stageDir 'server\save_parser_bridge.py').Replace('\', '\\')
$meta = & $reader -B -c "import sys, runpy; sys.path.insert(0, r'$engineDir'); sys.argv = [r'$bridgePath', '--catalog-meta']; runpy.run_path(sys.argv[0], run_name='__main__')"
if ($LASTEXITCODE) { throw 'Could not load packaged save reader' }
$catalog = $meta | ConvertFrom-Json
if (!$catalog.ok -or !$catalog.animals.Count -or !$catalog.sideMissions.Count -or $catalog.trophies.Count -ne 55 -or $catalog.standouts.Count -lt 200 -or $catalog.extraCollectibles.Count -ne 151) {
    throw 'Incomplete extended catalog in release'
}
[System.IO.File]::WriteAllText((Join-Path $stageDir 'server\extended_catalog.json'), $meta, [System.Text.UTF8Encoding]::new($false))
$privateFiles = Get-ChildItem -LiteralPath $stageDir -Recurse -File -Force | Where-Object {
    $_.Name -match '^(keys\.json|credentials\.json|\.env(\..*)?|.*\.(key|pem|sav|asav|jsav|pyc))$'
}
if ($privateFiles) { throw 'Unexpected private files or bytecode in release' }

$uncompressedBytes = (Get-ChildItem -LiteralPath $stageDir -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("Compressing {0:N1} MB -> {1} ..." -f ($uncompressedBytes / 1MB), $OutputZip)
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $OutputZip, [System.IO.Compression.CompressionLevel]::Optimal, $true)
$zipBytes = (Get-Item -LiteralPath $OutputZip).Length
Write-Host ("Built Release ZIP: {0} ({1:N1} MB zipped, {2:N1} MB unpacked)" -f $OutputZip, ($zipBytes / 1MB), ($uncompressedBytes / 1MB))
