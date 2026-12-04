[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PublishDirectory,
    [string]$SummaryPath = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$publishRoot = [System.IO.Path]::GetFullPath($PublishDirectory).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath $publishRoot -PathType Container)) {
    throw "Bundled runtime publish directory does not exist: '$publishRoot'."
}

$catRuntimeName = [string]::Concat([char]0x55B5, [char]0x54AA, '.exe')
$requiredFiles = @(
    "DeskBox.exe",
    "DeskBox.Updater.exe",
    "DeskBox.ThumbnailProxy.exe",
    "DeskBox.pri",
    "DeskBox.InstallManifest.txt",
    "Microsoft.UI.Xaml.dll",
    "Microsoft.UI.Input.dll",
    "Microsoft.WindowsAppRuntime.dll",
    "Microsoft.WindowsAppRuntime.Insights.Resource.dll",
    "deskbox_native.dll",
    "deskbox_desktop_mapping.dll",
    "Assets/SevenPaws/native/$catRuntimeName",
    "Assets/SevenPaws/LICENSE.txt",
    "Assets/MoYu/web/index.html",
    "Assets/MoYu/web/assets/audio/SOURCES.md",
    "MoYuHost/DeskBox.MoYuHost.exe",
    "MoYuHost/DeskBox.MoYuHost.dll",
    "MoYuHost/DeskBox.MoYuHost.runtimeconfig.json",
    "MoYuHost/System.Windows.Forms.dll",
    "MoYuHost/Microsoft.Web.WebView2.WinForms.dll",
    "TemperatureProbe/DeskBox.TemperatureProbe.exe",
    "TemperatureProbe/DeskBox.TemperatureProbe.dll",
    "TemperatureProbe/DeskBox.TemperatureProbe.runtimeconfig.json",
    "TemperatureProbe/LibreHardwareMonitorLib.dll"
)
$runtimeNames = @("coreclr.dll", "clrjit.dll", "hostfxr.dll", "hostpolicy.dll", "System.Private.CoreLib.dll")
foreach ($hostDirectory in @("MoYuHost", "TemperatureProbe")) {
    foreach ($runtimeName in $runtimeNames) {
        $requiredFiles += "$hostDirectory/$runtimeName"
    }
}
foreach ($relativePath in $requiredFiles) {
    $path = Join-Path $publishRoot $relativePath
    if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or
        (Get-Item -LiteralPath $path).Length -eq 0) {
        throw "Bundled runtime payload is missing nonempty '$relativePath'."
    }
}

$forbiddenRootFiles = @(
    "DeskBox.dll", "DeskBox.deps.json", "DeskBox.runtimeconfig.json",
    "DeskBox.Updater.dll", "DeskBox.Updater.deps.json", "DeskBox.Updater.runtimeconfig.json"
) + $runtimeNames
foreach ($relativePath in $forbiddenRootFiles) {
    if (Test-Path -LiteralPath (Join-Path $publishRoot $relativePath)) {
        throw "Bundled Native AOT payload contains forbidden root file '$relativePath'."
    }
}

$allFiles = @(Get-ChildItem -LiteralPath $publishRoot -File -Recurse)
$relativeFiles = @($allFiles | ForEach-Object {
    $_.FullName.Substring($publishRoot.Length + 1).Replace('\', '/')
})
$forbiddenFiles = @($relativeFiles | Where-Object {
    $_ -match '(?i)(^|/)(?:EastTown|AiTown)(?:/|\.)' -or
    $_ -match '(?i)\.pdb$'
})
if ($forbiddenFiles.Count -gt 0) {
    throw "Bundled runtime payload contains excluded files: $($forbiddenFiles -join ', ')."
}

$hostResults = @(
    foreach ($hostEntry in @(
            @{ Directory = "MoYuHost"; Name = "DeskBox.MoYuHost"; Frameworks = @("Microsoft.NETCore.App", "Microsoft.WindowsDesktop.App") },
            @{ Directory = "TemperatureProbe"; Name = "DeskBox.TemperatureProbe"; Frameworks = @("Microsoft.NETCore.App") })) {
        $configPath = Join-Path $publishRoot "$($hostEntry.Directory)/$($hostEntry.Name).runtimeconfig.json"
        $config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
        $runtimeOptions = $config.runtimeOptions
        foreach ($externalProperty in @("framework", "frameworks")) {
            if ($null -ne $runtimeOptions.PSObject.Properties[$externalProperty]) {
                throw "$($hostEntry.Directory) requests a system runtime through '$externalProperty'."
            }
        }
        $includedProperty = $runtimeOptions.PSObject.Properties["includedFrameworks"]
        if ($null -eq $includedProperty) {
            throw "$($hostEntry.Directory) has no includedFrameworks for its app-local runtime."
        }
        $includedFrameworks = @($includedProperty.Value)
        foreach ($frameworkName in $hostEntry.Frameworks) {
            $framework = @($includedFrameworks | Where-Object { $_.name -eq $frameworkName })
            if ($framework.Count -ne 1 -or [version]$framework[0].version -lt [version]"10.0.0") {
                throw "$($hostEntry.Directory) is missing bundled framework '$frameworkName' version 10 or later."
            }
        }
        [ordered]@{
            directory = $hostEntry.Directory
            includedFrameworks = $includedFrameworks
            externalRuntimeRequired = $false
            runtimeFiles = $runtimeNames
        }
    }
)

$installManifest = @(Get-Content -Encoding UTF8 -LiteralPath (Join-Path $publishRoot "DeskBox.InstallManifest.txt") |
    ForEach-Object { $_.Trim().Replace('\', '/') } |
    Where-Object { $_ })
$unlistedFiles = @($relativeFiles | Where-Object { $_ -notin $installManifest })
if ($unlistedFiles.Count -gt 0) {
    throw "Bundled runtime payload files are absent from DeskBox.InstallManifest.txt: $($unlistedFiles -join ', ')."
}

$result = [ordered]@{
    schemaVersion = 1
    generatedAtUtc = [DateTime]::UtcNow.ToString("o")
    publishDirectory = $publishRoot
    passed = $true
    mainAndUpdaterNativeAot = $true
    windowsAppRuntimePrivate = $true
    hosts = $hostResults
    requiredFiles = $requiredFiles
    fileCount = $allFiles.Count
    totalBytes = ($allFiles | Measure-Object Length -Sum).Sum
    installManifestComplete = $true
    eastTownAbsent = $true
    physicalCleanMachineTest = "not performed by this static payload audit"
}
$json = $result | ConvertTo-Json -Depth 8
if (-not [string]::IsNullOrWhiteSpace($SummaryPath)) {
    $summaryFullPath = [System.IO.Path]::GetFullPath($SummaryPath)
    [System.IO.Directory]::CreateDirectory((Split-Path -Parent $summaryFullPath)) | Out-Null
    [System.IO.File]::WriteAllText($summaryFullPath, $json, [System.Text.UTF8Encoding]::new($false))
}
$json
