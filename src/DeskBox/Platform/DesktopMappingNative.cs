using System.Runtime.InteropServices;
using DeskBox.Core.Persistence;

namespace DeskBox.Platform;

internal static class DesktopMappingNative
{
    private const string Library = "deskbox_desktop_mapping.dll";
    static DesktopMappingNative()
    {
        // Explorer pins callback code until it exits. Load an immutable
        // content-addressed copy so future builds/upgrades never overwrite
        // a DLL still mapped into Explorer.
        NativeLibrary.SetDllImportResolver(typeof(DesktopMappingNative).Assembly, (name, assembly, search) =>
        {
            if (name != Library) return 0;
            string target = DesktopMappingFileStore.GetNativeCopy(Library);
            return NativeLibrary.Load(target);
        });
    }
    [DllImport(Library, EntryPoint = "db_mapping_open", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int Open(out nint session);
    [DllImport(Library, EntryPoint = "db_mapping_command", CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode)]
    internal static extern int Command(nint session, int command, string path);
    [DllImport(Library, EntryPoint = "db_mapping_close", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int Close(nint session);
    [DllImport(Library, EntryPoint = "db_mapping_drag", CallingConvention = CallingConvention.Cdecl)]
    internal static extern unsafe int Drag(nint* paths, int count, out int outcome);
}
