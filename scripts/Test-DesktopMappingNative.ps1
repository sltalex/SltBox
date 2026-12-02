#Requires -Version 7.0
<#
.SYNOPSIS
Build and run a research-only native desktop interface probe.
.DESCRIPTION
Loads a small locally built DLL into Explorer's desktop thread. Default mode
queries the local Shell interfaces without installing an enumeration filter.
-ExerciseDesktop hides, refreshes, and restores only its own temporary file.
This is not the production desktop-mapping feature.
#>
[CmdletBinding()]
param([switch]$ExerciseDesktop, [switch]$CrashRecovery, [switch]$BuildOnly)
$ErrorActionPreference='Stop'
if($ExerciseDesktop -and $CrashRecovery){throw 'Choose either ExerciseDesktop or CrashRecovery.'}
if(-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
    throw 'This experimental probe currently requires x64 Windows and x64 PowerShell.'
}
$vswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$installation=& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if(-not $installation){throw 'Visual C++ x64 tools not found.'}
$toolVersion=(Get-Content (Join-Path $installation 'VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt')).Trim()
$compiler=Join-Path $installation "VC\Tools\MSVC\$toolVersion"
$sdk=Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10'
$sdkVersion=(Get-ChildItem (Join-Path $sdk 'Include') -Directory | Where-Object {Test-Path (Join-Path $_.FullName 'um\ShlObj_core.h')} | Sort-Object {[version]$_.Name} -Descending | Select-Object -First 1).Name
if(-not $sdkVersion){throw 'Windows SDK headers not found.'}
$output=Join-Path ([IO.Path]::GetTempPath()) ('deskbox-mapping-native-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($output)
$source=Join-Path $PSScriptRoot 'desktop-mapping-probe'
$oldInclude=$env:INCLUDE;$oldLib=$env:LIB
try {
    $env:INCLUDE="$compiler\include;$sdk\Include\$sdkVersion\ucrt;$sdk\Include\$sdkVersion\shared;$sdk\Include\$sdkVersion\um"
    $env:LIB="$compiler\lib\x64;$sdk\Lib\$sdkVersion\ucrt\x64;$sdk\Lib\$sdkVersion\um\x64"
    Push-Location $output
    try {
        & "$compiler\bin\Hostx64\x64\cl.exe" /nologo /std:c++17 /W4 /WX /EHsc /MT /LD /DUNICODE /D_UNICODE (Join-Path $source 'filter.cpp') /link /OUT:deskbox-mapping-probe.dll user32.lib shell32.lib shlwapi.lib ole32.lib oleaut32.lib uuid.lib
        if($LASTEXITCODE){throw 'Native filter build failed.'}
        & "$compiler\bin\Hostx64\x64\cl.exe" /nologo /std:c++17 /W4 /WX /EHsc /MT /DUNICODE /D_UNICODE (Join-Path $source 'controller.cpp') /link /OUT:controller.exe user32.lib shell32.lib shlwapi.lib ole32.lib oleaut32.lib uuid.lib
        if($LASTEXITCODE){throw 'Native controller build failed.'}
        $arguments=@((Join-Path $output 'deskbox-mapping-probe.dll'))
        if($ExerciseDesktop){$arguments+='--exercise'}
        if($CrashRecovery){$arguments+='--crash-recovery'}
        if(-not $BuildOnly) {
            & (Join-Path $output 'controller.exe') @arguments
            if($LASTEXITCODE){throw "Probe failed; build artifacts retained at $output"}
        }
        "Probe artifacts: $output"
    } finally {Pop-Location}
} finally {$env:INCLUDE=$oldInclude;$env:LIB=$oldLib}
