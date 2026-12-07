[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$BootstrapPath,
    [version]$MinimumVersion = '2.4.0.0'
)

$ErrorActionPreference = 'Stop'
try {
    $resolvedPath = (Resolve-Path -LiteralPath $BootstrapPath).Path
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DeskBoxRuntimeReadiness {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr LoadLibraryExW(string path, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi)]
    private static extern IntPtr GetProcAddress(IntPtr module, string name);
    [UnmanagedFunctionPointer(CallingConvention.StdCall, CharSet = CharSet.Unicode)]
    private delegate int Initialize(uint release, string tag, ulong minimum, uint options);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void Shutdown();
    public static int Check(IntPtr module, ulong minimum) {
        var initialize = (Initialize)Marshal.GetDelegateForFunctionPointer(
            GetProcAddress(module, "MddBootstrapInitialize2"), typeof(Initialize));
        var shutdown = (Shutdown)Marshal.GetDelegateForFunctionPointer(
            GetProcAddress(module, "MddBootstrapShutdown"), typeof(Shutdown));
        int result = initialize(0x00020004, "", minimum, 0);
        if (result >= 0) shutdown();
        return result;
    }
}
'@
    $module = [DeskBoxRuntimeReadiness]::LoadLibraryExW($resolvedPath, [IntPtr]::Zero, 0x1000)
    if ($module -eq [IntPtr]::Zero) {
        throw "Cannot load runtime bootstrap: Win32=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
    }
    $minimum = ([uint64]$MinimumVersion.Major -shl 48) -bor
        ([uint64]$MinimumVersion.Minor -shl 32) -bor
        ([uint64]$MinimumVersion.Build -shl 16) -bor [uint64]$MinimumVersion.Revision
    # Match the application's startup contract. Package inventory alone cannot
    # prove that Windows 10's DDLM and current-user registration are usable.
    $hr = [DeskBoxRuntimeReadiness]::Check($module, $minimum)
    Write-Output ('WindowsAppRuntime user={0} minimum={1} HRESULT=0x{2:X8}' -f
        [Security.Principal.WindowsIdentity]::GetCurrent().Name, $MinimumVersion, $hr)
    if ($hr -lt 0) { exit 1 }
    exit 0
} catch {
    Write-Output "WindowsAppRuntime check failed: $($_.Exception.Message)"
    exit 2
}
