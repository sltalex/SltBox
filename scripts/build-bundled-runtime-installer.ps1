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

# Carry the signed offline installer so a machine without Edge WebView2 can
# install every required runtime without a second download or manual setup.
$webViewArchitecture = if ($Platform -eq "ARM64") { "ARM64" } else { "X64" }
$webViewLink = if ($Platform -eq "ARM64") { "2099617" } else { "2124701" }
$webViewInstaller = Join-Path $outputPath "MicrosoftEdgeWebView2RuntimeInstaller$webViewArchitecture.exe"
if (-not (Test-Path -LiteralPath $webViewInstaller)) {
    & curl.exe --fail --location --retry 3 --output $webViewInstaller "https://go.microsoft.com/fwlink/p/?LinkId=$webViewLink"
    if ($LASTEXITCODE -ne 0) { throw "WebView2 offline installer download failed." }
}
$webViewSignature = Get-AuthenticodeSignature -LiteralPath $webViewInstaller
if ($webViewSignature.Status -ne "Valid" -or $webViewSignature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
    throw "WebView2 offline installer must have a valid Microsoft signature."
}
[ordered]@{
    file = [IO.Path]::GetFileName($webViewInstaller)
    bytes = (Get-Item -LiteralPath $webViewInstaller).Length
    sha256 = (Get-FileHash -LiteralPath $webViewInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
    signature = [string]$webViewSignature.Status
    signer = $webViewSignature.SignerCertificate.Subject
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputPath "webview2-offline-runtime.json") -Encoding UTF8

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
    "/DDeskBoxWebView2Installer=$webViewInstaller",
    "/DMyAppReleaseDir=$publishPath",
    "/O$outputPath",
    $installerScript
)
& $compiler @arguments 2>&1 | Tee-Object -FilePath (Join-Path $outputPath "inno-compile.log")
if ($LASTEXITCODE -ne 0) {
    throw "Bundled-runtime installer compilation failed."
}
