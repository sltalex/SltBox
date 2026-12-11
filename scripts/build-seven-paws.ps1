param([switch]$UseMirror)

$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot 'prepare-seven-paws-kurocat.ps1')
$source = Join-Path $repository 'modules\SevenPaws'
$assets = Join-Path $repository 'src\DeskBox\Assets\SevenPaws'
# Vite treats # in filesystem paths as URL fragments. Build a source snapshot in a plain path.
$staging = Join-Path ([IO.Path]::GetTempPath()) ('deskbox-sevenpaws-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging | Out-Null
robocopy $source $staging /E /XD node_modules dist .git target gen /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -gt 7) { throw "7paws staging failed: $LASTEXITCODE" }
$pnpm = (Get-Command pnpm -ErrorAction Stop).Source
Push-Location $staging
try {
    & $pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw '7paws dependency installation failed.' }
    & $pnpm build
    if ($LASTEXITCODE -ne 0) { throw '7paws frontend build failed.' }
} finally { Pop-Location }
New-Item -ItemType Directory -Force -Path $assets | Out-Null
Copy-Item -LiteralPath (Join-Path $source 'LICENSE') -Destination (Join-Path $assets 'LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $source 'UPSTREAM.json') -Destination (Join-Path $assets 'UPSTREAM.json') -Force
Copy-Item -LiteralPath (Join-Path $source 'vendor/water-reminder/LICENSE') -Destination (Join-Path $assets 'Water-Reminder-LICENSE.txt') -Force
New-Item -ItemType Directory -Force -Path (Join-Path $source 'dist') | Out-Null
Copy-Item -Path (Join-Path $staging 'dist\*') -Destination (Join-Path $source 'dist') -Recurse -Force
# Remove obsolete generated chunks before Tauri embeds the frontend.
$distAssets = Join-Path $source 'dist/assets'
$stagedAssets = Join-Path $staging 'dist/assets'
Get-ChildItem -LiteralPath $distAssets -File | Where-Object {
    $_.Name -match '^(?:fishing(?:Desktop(?:2d)?|Catches3d)|catCafeDesktop)-[\w-]+\.js$' -and
        -not (Test-Path -LiteralPath (Join-Path $stagedAssets $_.Name))
} | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
$cargoArgs = @('build', '--manifest-path', (Join-Path $source 'src-tauri\Cargo.toml'), '--release', '--locked', '--features', 'tauri/custom-protocol')
if ($UseMirror) {
    # A config file also works under Windows PowerShell's legacy native argument quoting.
    $mirrorConfig = Join-Path $staging 'cargo-mirror.toml'
    @'
[source.crates-io]
replace-with = "deskbox-mirror"
[source.deskbox-mirror]
registry = "sparse+https://rsproxy.cn/index/"
'@ | Set-Content -LiteralPath $mirrorConfig -Encoding ascii
    $cargoArgs += @('--config', $mirrorConfig)
}
& cargo @cargoArgs
if ($LASTEXITCODE -ne 0) { throw '7paws desktop runtime build failed.' }
$nativeAssets = Join-Path $assets 'native'
New-Item -ItemType Directory -Force -Path $nativeAssets | Out-Null
# Keep the upstream Cargo target internal; ship under the display name on Windows.
$runtimeFileName = [string]::Concat([char]0x55B5, [char]0x54AA, '.exe')
Copy-Item -LiteralPath (Join-Path $source 'src-tauri\target\release\7paws.exe') -Destination (Join-Path $nativeAssets $runtimeFileName) -Force
$legacyRuntime = Join-Path $nativeAssets '7paws.exe'
if (Test-Path -LiteralPath $legacyRuntime -PathType Leaf) { Remove-Item -LiteralPath $legacyRuntime -Force }
Write-Output "7paws desktop runtime built: $nativeAssets"
