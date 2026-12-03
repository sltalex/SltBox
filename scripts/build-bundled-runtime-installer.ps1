[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PublishDirectory,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidateSet("x64", "ARM64")][string]$Platform = "x64",
    [string]$InnoCompiler = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$publishPath = (Resolve-Path -LiteralPath $PublishDirectory).Path
$outputPath = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $outputPath -Force | Out-Null

# Fail before invoking Inno if any process would need a shared machine runtime.
& (Join-Path $PSScriptRoot "audit-bundled-runtime-payload.ps1") -PublishDirectory $publishPath -SummaryPath (Join-Path $outputPath "bundled-runtime-audit.json") | Out-Host

$compiler = if ($InnoCompiler) {
    (Resolve-Path -LiteralPath $InnoCompiler).Path
} else {
    $candidate = Join-Path ${env:ProgramFiles(x86)} "Inno Setup 6\ISCC.exe"
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        throw "Inno Setup 6 is required; supply -InnoCompiler explicitly."
    }
    $candidate
}
$installerName = if ($Platform -eq "ARM64") { "installer\DeskBox.arm64.iss" } else { "installer\DeskBox.iss" }
$installerScript = Join-Path $repoRoot $installerName
$arguments = @(
    "/Qp",
    "/DDeskBoxNativeAot=1",
    "/DDeskBoxBundledRuntime=1",
    "/DMyAppReleaseDir=$publishPath",
    "/O$outputPath",
    $installerScript
)
& $compiler @arguments 2>&1 | Tee-Object -FilePath (Join-Path $outputPath "inno-compile.log")
if ($LASTEXITCODE -ne 0) {
    throw "Bundled-runtime installer compilation failed."
}
