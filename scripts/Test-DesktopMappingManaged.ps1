#Requires -Version 7.0
param([string]$Executable = (Join-Path $PSScriptRoot '..\src\DeskBox\bin\Debug\net10.0-windows10.0.22621.0\DeskBox.exe'))
$ErrorActionPreference = 'Stop'
$Executable = [IO.Path]::GetFullPath($Executable)
$root = Join-Path ([IO.Path]::GetTempPath()) ('deskbox-mapping-ui-' + [Guid]::NewGuid().ToString('N'))
$token = [Guid]::NewGuid().ToString('N')
$fixture = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) "DeskBoxMappingAcceptance-$token.txt"
New-Item -ItemType Directory -Path (Join-Path $root 'data'), (Join-Path $root 'box-a'), (Join-Path $root 'box-b') | Out-Null
[IO.File]::WriteAllText((Join-Path $root 'fixture-token.txt'), $token)
$stream = [IO.File]::Open($fixture, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
try { $bytes = [Text.Encoding]::UTF8.GetBytes($token); $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
$widgets = @()
foreach ($name in @('a', 'b')) {
    $widgets += @{ id="mapping-ui-$name"; name="Mapping acceptance $name"; isDefaultTitle=$false; widgetKind='File'; x=180; y=180; width=330; height=380; isVisible=$true; mappedFolderPath=(Join-Path $root "box-$name"); followsDefaultStoragePath=$false; boundsCoordinateVersion=1 }
}
$settings = @{ schemaVersion=12; hasCompletedOnboarding=$true; completedOnboardingVersion=3; hasResolvedInitialFileWidgetSetup=$true; autoStart=$false; autoStartDefaultApplied=$true; autoCheckForUpdates=$false; globalHotkeyEnabled=$false; managedDropAction='DesktopMap' }
$settings | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $root 'data\settings.json') -Encoding utf8
@{ schemaVersion=1; layout=@{widgets=$widgets} } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $root 'data\widget-layout.json') -Encoding utf8
$oldRoot=$env:DESKBOX_DEV_DATA_ROOT; $oldSmoke=$env:DESKBOX_DEV_MAPPING_SMOKE
try {
    foreach ($phase in @('Map', 'Resume')) {
        $env:DESKBOX_DEV_DATA_ROOT=$root; $env:DESKBOX_DEV_MAPPING_SMOKE=$phase
        $process = Start-Process -FilePath $Executable -WindowStyle Hidden -PassThru
        if (-not $process.WaitForExit(45000)) {
            Stop-Process -Id $process.Id -Force
            throw "Managed mapping smoke timed out during $phase. Evidence: $root"
        }
        $result = Get-Content -LiteralPath (Join-Path $root "result-$phase.json") -Raw | ConvertFrom-Json
        if (-not $result.passed) { throw "$phase failed: $($result.error). Evidence: $root" }
        Write-Output "PASS $phase"
    }
    if ([IO.File]::ReadAllText($fixture) -ne $token) { throw 'Fixture contents changed; preserved for inspection.' }
    Remove-Item -LiteralPath $fixture
    Write-Output "PASS real widget projection, ownership transfer, restore command, original path/content, persisted restart. Evidence: $root"
} finally { $env:DESKBOX_DEV_DATA_ROOT=$oldRoot; $env:DESKBOX_DEV_MAPPING_SMOKE=$oldSmoke }
