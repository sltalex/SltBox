#Requires -Version 7.0
<#
.SYNOPSIS
Read-only cross-process and same-process Shell view capability probe.
.DESCRIPTION
Does not remove icons, change attributes, refresh Explorer, or modify app settings.
Exit 2 means the compatibility gate remains closed, not that the probe crashed.
An available legacy interface is only a candidate; behavioral validation is still required.
The same-process control creates a windowless Shell view in this process only.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) {
    throw 'This probe requires an interactive Windows desktop.'
}

if (-not ('DeskBox.DesktopMappingProbe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace DeskBox
{
    public sealed class DesktopMappingCapability
    {
        public string Target { get; set; } = "";
        public string Interface { get; set; } = "";
        public string HResult { get; set; } = "";
        public bool Available { get; set; }
    }

    public static class DesktopMappingProbe
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct ShellViewCreate
        {
            public uint Size;
            public IntPtr Folder;
            public IntPtr Outer;
            public IntPtr Callback;
        }
        [DllImport("shell32.dll")]
        private static extern int SHGetDesktopFolder(out IntPtr folder);
        [DllImport("shell32.dll")]
        private static extern int SHCreateShellFolderView(ref ShellViewCreate create, out IntPtr view);
        [DllImport("ole32.dll")]
        private static extern int CoInitializeEx(IntPtr reserved, uint flags);
        [DllImport("ole32.dll")]
        private static extern void CoUninitialize();
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int QueryService(IntPtr self, ref Guid service, ref Guid iid, out IntPtr result);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int QueryActiveView(IntPtr self, out IntPtr result);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int GetViewWindow(IntPtr self, out IntPtr result);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong(IntPtr window, int index);

        public static string ListViewStyle { get; private set; } = "Unavailable";
        public static bool ListViewUsesOwnerData { get; private set; }

        private static T Method<T>(IntPtr instance, int slot) where T : Delegate =>
            Marshal.GetDelegateForFunctionPointer<T>(
                Marshal.ReadIntPtr(Marshal.ReadIntPtr(instance), slot * IntPtr.Size));

        private static void Probe(List<DesktopMappingCapability> rows,
            string target, IntPtr instance, string name, string interfaceId)
        {
            IntPtr pointer = IntPtr.Zero;
            try
            {
                Guid iid = new Guid(interfaceId);
                int hr = Marshal.QueryInterface(instance, in iid, out pointer);
                rows.Add(new DesktopMappingCapability {
                    Target = target, Interface = name,
                    HResult = "0x" + hr.ToString("X8"), Available = hr >= 0 && pointer != IntPtr.Zero
                });
            }
            finally
            {
                if (pointer != IntPtr.Zero) Marshal.Release(pointer);
            }
        }

        public static DesktopMappingCapability[] ProbeOwnedView()
        {
            // This is not Explorer's desktop. No view window is created and no
            // object membership, file attributes, or desktop state is changed.
            int initialized = CoInitializeEx(IntPtr.Zero, 2);
            IntPtr folder = IntPtr.Zero, view = IntPtr.Zero;
            var rows = new List<DesktopMappingCapability>();
            try
            {
                // A COM apartment already initialized in another mode is usable.
                if (initialized < 0 && initialized != unchecked((int)0x80010106))
                    Marshal.ThrowExceptionForHR(initialized);
                Marshal.ThrowExceptionForHR(SHGetDesktopFolder(out folder));
                var create = new ShellViewCreate {
                    Size = (uint)Marshal.SizeOf<ShellViewCreate>(), Folder = folder
                };
                Marshal.ThrowExceptionForHR(SHCreateShellFolderView(ref create, out view));
                Probe(rows, "OwnedWindowlessView", view, "IShellView", "000214E3-0000-0000-C000-000000000046");
                Probe(rows, "OwnedWindowlessView", view, "IShellFolderView", "37A378C0-F82D-11CE-AE65-08002B2E1262");
                return rows.ToArray();
            }
            finally
            {
                if (view != IntPtr.Zero) Marshal.Release(view);
                if (folder != IntPtr.Zero) Marshal.Release(folder);
                if (initialized >= 0) CoUninitialize();
            }
        }

        public static DesktopMappingCapability[] Run(object desktop)
        {
            ListViewStyle = "Unavailable";
            ListViewUsesOwnerData = false;
            IntPtr unknown = IntPtr.Zero, provider = IntPtr.Zero;
            IntPtr browser = IntPtr.Zero, view = IntPtr.Zero;
            var rows = new List<DesktopMappingCapability>();
            try
            {
                unknown = Marshal.GetIUnknownForObject(desktop);
                Guid providerId = new Guid("6D5140C1-7436-11CE-8034-00AA006009FA");
                Marshal.ThrowExceptionForHR(Marshal.QueryInterface(unknown, in providerId, out provider));
                Guid browserId = new Guid("000214E2-0000-0000-C000-000000000046");
                Guid topLevelBrowser = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
                var query = Method<QueryService>(provider, 3);
                Marshal.ThrowExceptionForHR(query(provider, ref topLevelBrowser, ref browserId, out browser));
                Marshal.ThrowExceptionForHR(Method<QueryActiveView>(browser, 15)(browser, out view));
                IntPtr viewWindow;
                Marshal.ThrowExceptionForHR(Method<GetViewWindow>(view, 3)(view, out viewWindow));
                IntPtr listView = FindWindowEx(viewWindow, IntPtr.Zero, "SysListView32", null);
                if (listView != IntPtr.Zero)
                {
                    int style = GetWindowLong(listView, -16);
                    ListViewStyle = "0x" + style.ToString("X8");
                    ListViewUsesOwnerData = (style & 0x1000) != 0;
                }

                // Positive controls ensure failures are from the real active desktop
                // view, rather than from probing the automation wrapper by mistake.
                Probe(rows, "DesktopView", view, "IShellView", "000214E3-0000-0000-C000-000000000046");
                Probe(rows, "DesktopView", view, "IFolderView", "CDE725B0-CCC9-4519-917E-325D72FAB4CE");
                Probe(rows, "DesktopView", view, "IFolderView2", "1AF3A467-214F-4298-908E-06B03E0B39F9");
                Probe(rows, "DesktopView", view, "IShellFolderView", "37A378C0-F82D-11CE-AE65-08002B2E1262");
                Probe(rows, "DesktopView", view, "IFolderFilterSite", "C0A651F5-B48B-11D2-B5ED-006097C686F6");
                Probe(rows, "DesktopBrowser", browser, "IFolderFilterSite", "C0A651F5-B48B-11D2-B5ED-006097C686F6");
                return rows.ToArray();
            }
            finally
            {
                foreach (IntPtr pointer in new[] { view, browser, provider, unknown })
                    if (pointer != IntPtr.Zero) Marshal.Release(pointer);
            }
        }
    }
}
'@
}

$shellApp = $null
$shellWindows = $null
$desktopView = $null
try {
    $shellApp = New-Object -ComObject Shell.Application
    $shellWindows = $shellApp.Windows()
    $desktopHwnd = 0
    $desktopView = $shellWindows.FindWindowSW(0, 0, 8, [ref]$desktopHwnd, 1)
    if ($null -eq $desktopView) {
        throw 'Explorer did not expose an active desktop automation object.'
    }

    $capabilities = [DeskBox.DesktopMappingProbe]::Run($desktopView)
    $controls = @($capabilities | Where-Object { $_.Interface -in @('IShellView', 'IFolderView', 'IFolderView2') })
    if ($controls.Count -ne 3 -or @($controls | Where-Object { -not $_.Available }).Count -gt 0) {
        throw 'Desktop view positive controls failed; this result cannot establish compatibility.'
    }

    $legacyCandidate = @($capabilities | Where-Object { $_.Interface -eq 'IShellFolderView' -and $_.Available }).Count -gt 0
    $filterCandidate = @($capabilities | Where-Object { $_.Interface -eq 'IFolderFilterSite' -and $_.Available }).Count -gt 0
    $os = Get-CimInstance Win32_OperatingSystem
    [ordered]@{
        ProbeVersion = 2
        Timestamp = [DateTimeOffset]::Now.ToString('o')
        OperatingSystem = $os.Caption
        Version = $os.Version
        BuildNumber = $os.BuildNumber
        ProcessArchitecture = [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString()
        DesktopWindow = ('0x{0:X}' -f $desktopHwnd)
        ListViewStyle = [DeskBox.DesktopMappingProbe]::ListViewStyle
        ListViewUsesOwnerData = [DeskBox.DesktopMappingProbe]::ListViewUsesOwnerData
        Capabilities = $capabilities
        SameProcessControl = [DeskBox.DesktopMappingProbe]::ProbeOwnedView()
        GateStatus = $(if ($legacyCandidate -or $filterCandidate) { 'BehavioralValidationRequired' } else { 'BlockedNoValidatedHideBackend' })
        GateScope = 'External desktop control only; does not rule out an Explorer-local component.'
        FileMutationPerformed = $false
        DesktopMutationPerformed = $false
        Note = 'Interface availability does not prove reliable icon hiding. No hide, refresh, drag, restart, or recovery tests have passed from this probe alone.'
    } | ConvertTo-Json -Depth 5
}
finally {
    foreach ($comObject in @($desktopView, $shellWindows, $shellApp)) {
        if ($null -ne $comObject -and [Runtime.InteropServices.Marshal]::IsComObject($comObject)) {
            [void][Runtime.InteropServices.Marshal]::ReleaseComObject($comObject)
        }
    }
}

# Keep an interface-presence result from being mistaken for feature acceptance.
exit 2
