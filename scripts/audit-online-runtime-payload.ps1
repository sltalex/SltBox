[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PublishDirectory,
    [string]$SummaryPath = ""
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$root = (Resolve-Path -LiteralPath $PublishDirectory).Path.TrimEnd('\', '/')
$catName = [string]::Concat([char]0x55B5, [char]0x54AA, '.exe')
$required = @(
    "DeskBox.exe", "DeskBox.Updater.exe", "DeskBox.ThumbnailProxy.exe", "DeskBox.pri",
    "deskbox_native.dll", "deskbox_desktop_mapping.dll", "DeskBox.InstallManifest.txt",
    "Assets/SevenPaws/native/$catName", "Assets/SevenPaws/LICENSE.txt",
    "Assets/MoYu/web/index.html", "Assets/MoYu/web/assets/audio/SOURCES.md",
    "MoYuHost/DeskBox.MoYuHost.exe", "MoYuHost/DeskBox.MoYuHost.dll",
    "MoYuHost/DeskBox.MoYuHost.deps.json", "MoYuHost/DeskBox.MoYuHost.runtimeconfig.json",
    "MoYuHost/Microsoft.Web.WebView2.WinForms.dll",
    "TemperatureProbe/DeskBox.TemperatureProbe.exe", "TemperatureProbe/DeskBox.TemperatureProbe.dll",
    "TemperatureProbe/DeskBox.TemperatureProbe.deps.json", "TemperatureProbe/DeskBox.TemperatureProbe.runtimeconfig.json",
    "TemperatureProbe/LibreHardwareMonitorLib.dll"
)
foreach ($file in $required) {
    $item = Get-Item -LiteralPath (Join-Path $root $file) -ErrorAction SilentlyContinue
    if ($null -eq $item -or $item.PSIsContainer -or $item.Length -eq 0) { throw "Online payload missing '$file'." }
}
$files = @(Get-ChildItem -LiteralPath $root -File -Recurse)
$paths = @($files | ForEach-Object { $_.FullName.Substring($root.Length + 1).Replace('\', '/') })
$forbidden = @($paths | Where-Object {
    $_ -match '(?i)(^|/)(coreclr|clrjit|hostfxr|hostpolicy|System.Private.CoreLib|System.Windows.Forms)\.dll$' -or
    $_ -match '(?i)(^|/)(Microsoft\.UI\.(Xaml|Input)|Microsoft\.WindowsAppRuntime(?!\.Bootstrap\.dll$)(?:\.[^/]+)?)\.dll$' -or
    $_ -match '(?i)(^|/)(?:MicrosoftEdgeWebView2RuntimeInstaller[^/]*|MicrosoftEdgeWebview2Setup|WindowsAppRuntimeInstall[^/]*|windowsdesktop-runtime-[^/]+)\.exe$' -or
    $_ -match '(?i)(^|/)(?:EastTown|AiTown)(?:/|\.)|\.pdb$' -or
    $_ -match '^(DeskBox|DeskBox.Updater)\.(dll|deps.json|runtimeconfig.json)$'
})
if ($forbidden.Count) { throw "Online payload embeds forbidden runtime/debug files: $($forbidden -join ', ')." }
foreach ($hostEntry in @(
    @{ Path = "MoYuHost/DeskBox.MoYuHost"; Framework = "Microsoft.WindowsDesktop.App" },
    @{ Path = "TemperatureProbe/DeskBox.TemperatureProbe"; Framework = "Microsoft.NETCore.App" })) {
    $options = (Get-Content -Raw -LiteralPath (Join-Path $root ($hostEntry.Path + '.runtimeconfig.json')) | ConvertFrom-Json).runtimeOptions
    if ($options.PSObject.Properties['includedFrameworks']) { throw "$($hostEntry.Path) still bundles frameworks." }
    $frameworks = @()
    foreach ($key in @('framework', 'frameworks')) {
        if ($options.PSObject.Properties[$key]) { $frameworks += @($options.$key) }
    }
    $matching = @($frameworks | Where-Object { $_.name -eq $hostEntry.Framework -and [version]$_.version -ge [version]'10.0.0' -and [version]$_.version -lt [version]'11.0.0' })
    if ($matching.Count -ne 1) { throw "$($hostEntry.Path) must request shared $($hostEntry.Framework) 10.x." }
}
$manifest = @(Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root 'DeskBox.InstallManifest.txt') | ForEach-Object { $_.Trim().Replace('\', '/') })
$missing = @($paths | Where-Object { $_ -notin $manifest })
if ($missing.Count) { throw "Online payload files absent from install manifest: $($missing -join ', ')." }
$result = [ordered]@{
    schemaVersion = 1; dependencyMode = 'online'; passed = $true
    publishDirectory = $root; fileCount = $files.Count
    totalBytes = ($files | Measure-Object Length -Sum).Sum
    mainAndUpdaterNativeAot = $true; helperRuntimeMode = 'framework-dependent'
    runtimeInstallersEmbedded = $false; installManifestComplete = $true
    physicalCleanMachineTest = 'not performed by this static audit'
}
$json = $result | ConvertTo-Json -Depth 5
if ($SummaryPath) { [IO.File]::WriteAllText([IO.Path]::GetFullPath($SummaryPath), $json, [Text.UTF8Encoding]::new($false)) }
$json
