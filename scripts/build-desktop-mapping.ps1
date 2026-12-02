param(
    [ValidateSet('x64','ARM64')][string]$Platform = 'x64',
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [switch]$Test
)
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$requiredComponent = if ($Platform -eq 'ARM64') { 'Microsoft.VisualStudio.Component.VC.Tools.ARM64' } else { 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64' }
$installation = & $vswhere -latest -products '*' -requires $requiredComponent -property installationPath
if (-not $installation) { throw "Visual C++ $Platform build tools are required for desktop mapping ($requiredComponent)." }
$version = (Get-Content (Join-Path $installation 'VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt')).Trim()
$compiler = Join-Path $installation "VC\Tools\MSVC\$version"
$sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10'
$sdkVersion = (Get-ChildItem (Join-Path $sdk 'Include') -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'um\ShlObj_core.h') } | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1).Name
$architecture = $Platform.ToLowerInvariant()
$output = [IO.Path]::GetFullPath($OutputDirectory)
[void][IO.Directory]::CreateDirectory($output)
$source = Join-Path $PSScriptRoot '..\native\desktop-mapping'
$oldInclude = $env:INCLUDE; $oldLib = $env:LIB
try {
    $env:INCLUDE = "$compiler\include;$sdk\Include\$sdkVersion\ucrt;$sdk\Include\$sdkVersion\shared;$sdk\Include\$sdkVersion\um"
    $env:LIB = "$compiler\lib\$architecture;$sdk\Lib\$sdkVersion\ucrt\$architecture;$sdk\Lib\$sdkVersion\um\$architecture"
    Push-Location $output
    try {
        & "$compiler\bin\Hostx64\$architecture\cl.exe" /nologo /std:c++17 /W4 /WX /EHsc /MT /O2 /LD /DUNICODE /D_UNICODE (Join-Path $source 'filter.cpp') (Join-Path $source 'client.cpp') (Join-Path $source 'drag.cpp') /link /OUT:deskbox_desktop_mapping.dll user32.lib shell32.lib shlwapi.lib ole32.lib oleaut32.lib uuid.lib
        if ($LASTEXITCODE) { throw 'Desktop mapping native build failed.' }
        if ($Test) {
            & "$compiler\bin\Hostx64\$architecture\cl.exe" /nologo /std:c++17 /W4 /WX /EHsc /MT /DUNICODE /D_UNICODE (Join-Path $source 'tests.cpp') /link /OUT:desktop-mapping-tests.exe user32.lib shell32.lib shlwapi.lib ole32.lib oleaut32.lib uuid.lib
            if ($LASTEXITCODE) { throw 'Desktop mapping test build failed.' }
            & (Join-Path $output 'desktop-mapping-tests.exe') (Join-Path $output 'deskbox_desktop_mapping.dll')
            if ($LASTEXITCODE) { throw 'Desktop mapping native tests failed.' }
        }
    } finally { Pop-Location }
} finally { $env:INCLUDE = $oldInclude; $env:LIB = $oldLib }
