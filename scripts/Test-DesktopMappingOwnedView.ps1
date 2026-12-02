#Requires -Version 7.0
<#
.SYNOPSIS
Tests view-only removal in a private, invisible Shell view of temporary files.
.DESCRIPTION
Does not load code into Explorer or touch desktop items. Creates two owned test
files and an invisible host window, removes one view entry, restores it, and
tests an enumeration filter across refresh. This is not real-desktop acceptance.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This probe requires Windows.' }

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Threading;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Runtime.InteropServices;

public static class DeskBoxOwnedViewProbe
{
    [ComVisible(true), Guid("2047E320-F2A9-11CE-AE65-08002B2E1262"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IViewCallback {
        [PreserveSig] int MessageSFVCB(uint message, UIntPtr wParam, IntPtr lParam);
    }
    [ComVisible(true), Guid("9CC22886-DC8E-11D2-B1D0-00C04F8EEB3E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IViewFilter {
        [PreserveSig] int ShouldShow(IntPtr folder, IntPtr parentPidl, IntPtr itemPidl);
        [PreserveSig] int GetEnumFlags(IntPtr folder, IntPtr parentPidl, IntPtr hwnd, IntPtr flags);
    }
    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class Callback : IViewCallback, IViewFilter {
        public IntPtr Original, OriginalFilter, HiddenPidl;
        public bool Enabled;
        public int Excluded;
        public int MessageSFVCB(uint message, UIntPtr wParam, IntPtr lParam) {
            try { return Original==IntPtr.Zero ? unchecked((int)0x80004001) : Slot<CallbackMessage>(Original,3)(Original,message,wParam,lParam); }
            catch { return unchecked((int)0x80004005); }
        }
        public int ShouldShow(IntPtr folder, IntPtr parentPidl, IntPtr itemPidl) {
            try {
                if(OriginalFilter!=IntPtr.Zero) {
                    int hr=Slot<FilterShow>(OriginalFilter,3)(OriginalFilter,folder,parentPidl,itemPidl);
                    if(hr!=0) return hr;
                }
                if(Enabled && itemPidl!=IntPtr.Zero && HiddenPidl!=IntPtr.Zero && ILIsEqual(itemPidl,HiddenPidl)) { Excluded++; return 1; }
                return 0;
            } catch { return unchecked((int)0x80004005); }
        }
        public int GetEnumFlags(IntPtr folder, IntPtr parentPidl, IntPtr hwnd, IntPtr flags) {
            try { return OriginalFilter==IntPtr.Zero ? unchecked((int)0x80004001) : Slot<FilterFlags>(OriginalFilter,4)(OriginalFilter,folder,parentPidl,hwnd,flags); }
            catch { return unchecked((int)0x80004005); }
        }
    }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct FolderSettings { public uint Mode, Flags; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Message {
        public IntPtr Window; public uint Id; public UIntPtr WParam; public IntPtr LParam;
        public uint Time; public Point Position; public uint Private;
    }
    [DllImport("ole32.dll")] static extern int CoInitializeEx(IntPtr reserved, uint flags);
    [DllImport("ole32.dll")] static extern void CoUninitialize();
    [DllImport("ole32.dll")] static extern int CoCreateInstance(in Guid clsid, IntPtr outer, uint context, in Guid iid, out IntPtr instance);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern int SHParseDisplayName(string path, IntPtr context, out IntPtr pidl, uint mask, out uint attributes);
    [DllImport("shell32.dll")] [return:MarshalAs(UnmanagedType.Bool)] static extern bool ILIsEqual(IntPtr first, IntPtr second);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint extended, string cls, string name, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr data);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool PeekMessage(out Message message, IntPtr window, uint first, uint last, uint remove);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref Message message);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Message message);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Init(IntPtr self, IntPtr owner, ref Rect bounds, ref FolderSettings settings);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int NoArgs(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Navigate(IntPtr self, IntPtr pidl, uint flags);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QueryView(IntPtr self, in Guid iid, out IntPtr view);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Count(IntPtr self, uint flags, out int count);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Item(IntPtr self, int index, out IntPtr pidl);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ChangeObject(IntPtr self, IntPtr pidl, out uint index);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int SetCallback(IntPtr self, IntPtr callback, out IntPtr old);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CallbackMessage(IntPtr self, uint message, UIntPtr wParam, IntPtr lParam);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int FilterShow(IntPtr self, IntPtr folder, IntPtr parentPidl, IntPtr itemPidl);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int FilterFlags(IntPtr self, IntPtr folder, IntPtr parentPidl, IntPtr hwnd, IntPtr flags);
    static T Slot<T>(IntPtr self, int slot) where T : Delegate => Marshal.GetDelegateForFunctionPointer<T>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(self), slot * IntPtr.Size));
    static void Check(int hr) => Marshal.ThrowExceptionForHR(hr);
    static void Pump(int milliseconds) {
        var elapsed = Stopwatch.StartNew();
        do {
            int drained = 0;
            while (drained++ < 100 && PeekMessage(out Message message, IntPtr.Zero, 0, 0, 1)) {
                TranslateMessage(ref message); DispatchMessage(ref message);
            }
            Thread.Sleep(10);
        } while (elapsed.ElapsedMilliseconds < milliseconds);
    }
    static int Items(IntPtr view) { Check(Slot<Count>(view, 7)(view, 2, out int count)); return count; }
    static int WaitForCount(IntPtr view, int expected, int timeout=3000) {
        var elapsed=Stopwatch.StartNew(); int count;
        do { Pump(30); count=Items(view); } while(count != expected && elapsed.ElapsedMilliseconds < timeout);
        return count;
    }
    public sealed class Result {
        public int BaselineCount {get;set;}
        public int AfterRemoveCount {get;set;}
        public int AfterAddCount {get;set;}
        public int AfterSecondRemoveCount {get;set;}
        public int AfterRefreshCount {get;set;}
        public int AfterFilteredRefreshCount {get;set;}
        public int AfterFilterDisabledRefreshCount {get;set;}
        public int FilterExclusionCount {get;set;}
        public bool FileHashesUnchanged {get;set;}
        public bool FileAttributesUnchanged {get;set;}
        public bool RealDesktopTouched {get;set;}
        public bool ViewOnlyRemoveAndRestorePassed {get;set;}
        public bool RefreshRepopulatedRemovedItem {get;set;}
        public bool FilteredRefreshPassed {get;set;}
    }
    public static Result Run(string root) {
        if (Thread.CurrentThread.GetApartmentState()!=ApartmentState.STA) throw new InvalidOperationException("Run with pwsh -STA.");
        string first=Path.Combine(root,"first.txt"), second=Path.Combine(root,"second.txt");
        byte[] a=SHA256.HashData(File.ReadAllBytes(first)), b=SHA256.HashData(File.ReadAllBytes(second));
        var aa=File.GetAttributes(first); var ab=File.GetAttributes(second);
        IntPtr browser=IntPtr.Zero, folderView=IntPtr.Zero, objects=IntPtr.Zero, shellView=IntPtr.Zero;
        IntPtr owner=IntPtr.Zero, rootPidl=IntPtr.Zero, itemPidl=IntPtr.Zero;
        IntPtr callbackPointer=IntPtr.Zero;
        Callback callback=null;
        int initialized=CoInitializeEx(IntPtr.Zero,2); Check(initialized);
        bool browserInitialized=false;
        try {
            owner=CreateWindowEx(0,"STATIC","DeskBox isolated Shell probe",0,0,0,320,240,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
            if(owner==IntPtr.Zero) throw new InvalidOperationException("Cannot create hidden owner window.");
            var clsid=new Guid("71F96385-DDD6-48D3-A0C1-AE06E8B055FB"); var browserId=new Guid("DFD3B6B5-C10C-4BE9-85F6-A66969F402F6");
            Check(CoCreateInstance(in clsid,IntPtr.Zero,1,in browserId,out browser));
            var bounds=new Rect {Right=320,Bottom=240}; var settings=new FolderSettings {Mode=1,Flags=0x10000000};
            Check(Slot<Init>(browser,3)(browser,owner,ref bounds,ref settings)); browserInitialized=true;
            Check(SHParseDisplayName(root,IntPtr.Zero,out rootPidl,0,out _));
            Check(Slot<Navigate>(browser,13)(browser,rootPidl,0));
            var folderViewId=new Guid("CDE725B0-CCC9-4519-917E-325D72FAB4CE");
            var elapsed=Stopwatch.StartNew();
            int hr;
            do { Pump(30); hr=Slot<QueryView>(browser,17)(browser,in folderViewId,out folderView); } while(hr<0 && elapsed.ElapsedMilliseconds<5000);
            Check(hr);
            var objectsId=new Guid("37A378C0-F82D-11CE-AE65-08002B2E1262");
            var shellViewId=new Guid("000214E3-0000-0000-C000-000000000046");
            Check(Marshal.QueryInterface(folderView,in objectsId,out objects));
            Check(Marshal.QueryInterface(folderView,in shellViewId,out shellView));
            var result=new Result {BaselineCount=WaitForCount(folderView,2)};
            if(result.BaselineCount!=2) throw new InvalidOperationException("Private view did not enumerate the two fixture files.");
            Check(Slot<Item>(folderView,6)(folderView,0,out itemPidl));
            Check(Slot<ChangeObject>(objects,10)(objects,itemPidl,out _)); result.AfterRemoveCount=WaitForCount(folderView,1);
            Check(Slot<ChangeObject>(objects,8)(objects,itemPidl,out _)); result.AfterAddCount=WaitForCount(folderView,2);
            Check(Slot<ChangeObject>(objects,10)(objects,itemPidl,out _)); result.AfterSecondRemoveCount=WaitForCount(folderView,1);
            Check(Slot<NoArgs>(shellView,8)(shellView)); result.AfterRefreshCount=WaitForCount(folderView,2);
            callback=new Callback {HiddenPidl=itemPidl,Enabled=true};
            callbackPointer=Marshal.GetComInterfaceForObject(callback,typeof(IViewCallback));
            Check(Slot<SetCallback>(objects,27)(objects,callbackPointer,out IntPtr original));
            callback.Original=original;
            if(original!=IntPtr.Zero) {
                var filterId=new Guid("9CC22886-DC8E-11D2-B1D0-00C04F8EEB3E");
                Marshal.QueryInterface(original,in filterId,out callback.OriginalFilter);
            }
            Check(Slot<NoArgs>(shellView,8)(shellView));
            result.AfterFilteredRefreshCount=WaitForCount(folderView,1);
            result.FilterExclusionCount=callback.Excluded;
            callback.Enabled=false;
            Check(Slot<NoArgs>(shellView,8)(shellView));
            result.AfterFilterDisabledRefreshCount=WaitForCount(folderView,2);
            result.FileHashesUnchanged=Convert.ToHexString(a)==Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(first))) && Convert.ToHexString(b)==Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(second)));
            result.FileAttributesUnchanged=aa==File.GetAttributes(first) && ab==File.GetAttributes(second);
            result.ViewOnlyRemoveAndRestorePassed=result.BaselineCount==2 && result.AfterRemoveCount==1 && result.AfterAddCount==2 && result.FileHashesUnchanged && result.FileAttributesUnchanged;
            result.RefreshRepopulatedRemovedItem=result.AfterSecondRemoveCount==1 && result.AfterRefreshCount==2;
            result.FilteredRefreshPassed=result.AfterFilteredRefreshCount==1 && result.FilterExclusionCount>0 && result.AfterFilterDisabledRefreshCount==2;
            return result;
        } finally {
            if(callbackPointer!=IntPtr.Zero) {
                if(callback!=null) {
                    callback.Enabled=false;
                    int hr=Slot<SetCallback>(objects,27)(objects,callback.Original,out IntPtr previous);
                    if(previous!=IntPtr.Zero)Marshal.Release(previous);
                    Check(hr);
                }
                Marshal.Release(callbackPointer);
            }
            if(itemPidl!=IntPtr.Zero) Marshal.FreeCoTaskMem(itemPidl);
            if(shellView!=IntPtr.Zero) Marshal.Release(shellView);
            if(objects!=IntPtr.Zero) Marshal.Release(objects);
            if(folderView!=IntPtr.Zero) Marshal.Release(folderView);
            if(browserInitialized) Slot<NoArgs>(browser,4)(browser);
            if(callback!=null) {
                if(callback.OriginalFilter!=IntPtr.Zero)Marshal.Release(callback.OriginalFilter);
                if(callback.Original!=IntPtr.Zero)Marshal.Release(callback.Original);
                GC.KeepAlive(callback);
            }
            if(browser!=IntPtr.Zero) Marshal.Release(browser);
            if(rootPidl!=IntPtr.Zero) Marshal.FreeCoTaskMem(rootPidl);
            if(owner!=IntPtr.Zero) DestroyWindow(owner);
            CoUninitialize();
        }
    }
}
'@

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('deskbox-owned-view-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixtureRoot)
try {
    [IO.File]::WriteAllText((Join-Path $fixtureRoot 'first.txt'), 'DeskBox isolated Shell view fixture A')
    [IO.File]::WriteAllText((Join-Path $fixtureRoot 'second.txt'), 'DeskBox isolated Shell view fixture B')
    $result = [DeskBoxOwnedViewProbe]::Run($fixtureRoot)
    $result | ConvertTo-Json
    if (-not $result.ViewOnlyRemoveAndRestorePassed -or -not $result.RefreshRepopulatedRemovedItem -or -not $result.FilteredRefreshPassed) {
        throw 'View-only remove, restore, or refresh-filter verification failed.'
    }
}
finally {
    # Delete only the two files created above, and remove the directory only if
    # empty. Never recursively remove a computed or externally populated path.
    foreach ($name in @('first.txt', 'second.txt')) {
        Remove-Item -LiteralPath (Join-Path $fixtureRoot $name) -Force -ErrorAction SilentlyContinue
    }
    [IO.Directory]::Delete($fixtureRoot, $false)
}
