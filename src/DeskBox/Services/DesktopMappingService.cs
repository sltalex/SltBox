using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using DeskBox.Platform;
using DeskBox.Core.Persistence;
using System.Text.Json.Nodes;
using DeskBox.Models;

namespace DeskBox.Services;

/// <summary>
/// Owns local desktop membership. Files never pass through the transfer engine.
/// Durable receipts precede hiding; Explorer restores on controller death.
/// </summary>
internal sealed class DesktopMappingService
{
    private static readonly ConditionalWeakTable<SettingsService, DesktopMappingService> Instances = new();
    private static readonly List<WeakReference<DesktopMappingService>> Live = [];
    private readonly SettingsService _settings;
    private readonly string _storePath;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly List<Entry> _entries = [];
    private readonly HashSet<string> _applied = new(StringComparer.OrdinalIgnoreCase);
    private readonly Timer _timer;
    private nint _session;
    private bool _loaded, _stopped;
    internal event Action? Changed;

    private sealed record Entry(string WidgetId, string Path, DesktopOrganizationDestinationIdentity Identity);

    internal static DesktopMappingService For(SettingsService settings) =>
        Instances.GetValue(settings, value => new DesktopMappingService(value));

    private DesktopMappingService(SettingsService settings)
    {
        _settings = settings;
        // Outside the portable settings/data payload: absolute desktop paths
        // and file IDs must never become active on another computer.
        _storePath = settings.DesktopMappingStorePath;
        lock (Live) Live.Add(new(this));
        _settings.SettingsChanged += OnSettingsChanged;
        _timer = new Timer(state => { _ = ReconcileQuietlyAsync(); }, null, Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
    }

    internal static bool IsMappedAnywhere(string path)
    {
        lock (Live)
        {
            foreach (var weak in Live)
                if (weak.TryGetTarget(out var service) && service.IsMapped(path)) return true;
        }
        return false;
    }

    internal bool IsMapped(string path, string? widgetId = null)
    {
        lock (_entries) return _entries.Any(e =>
            (widgetId is null || e.WidgetId == widgetId) &&
            string.Equals(e.Path, path, StringComparison.OrdinalIgnoreCase));
    }

    internal string[] GetPaths(string widgetId)
    {
        lock (_entries) return _entries.Where(e => e.WidgetId == widgetId).Select(e => e.Path).ToArray();
    }

    internal static bool IsDesktopChild(string path)
    {
        var (user, shared) = FileService.GetDesktopPaths();
        string? parent = Path.GetDirectoryName(Path.GetFullPath(path));
        return string.Equals(parent, Path.TrimEndingDirectorySeparator(user), StringComparison.OrdinalIgnoreCase) ||
            string.Equals(parent, Path.TrimEndingDirectorySeparator(shared), StringComparison.OrdinalIgnoreCase);
    }

    internal Task InitializeAsync()
    {
        _timer.Change(TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(2));
        return ReconcileQuietlyAsync();
    }

    internal async Task MapAsync(string widgetId, IEnumerable<string> paths)
    {
        string[] targets = paths.Select(Path.GetFullPath).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        await _gate.WaitAsync();
        try
        {
            ObjectDisposedException.ThrowIf(_stopped, this);
            Load();
            if (!_settings.Settings.WidgetLayout.Widgets.Any(w => w.Id == widgetId && !w.IsDisabled && w.WidgetKind == WidgetKind.File))
                throw new InvalidOperationException("The destination widget is unavailable.");
            var additions = targets.Select(path =>
            {
                if (!IsDesktopChild(path) || FileService.IsFilteredFromWidgetDisplay(path))
                    throw new InvalidOperationException("Desktop mapping accepts visible files and folders directly on the desktop only.");
                var identity = FileService.CaptureUndoReceiptIdentity(path) ??
                    throw new IOException("The desktop file identity could not be read.");
                return new Entry(widgetId, path, identity);
            }).ToArray();
            await Task.Run(() =>
            {
                EnsureSession();
                Entry[] before;
                lock (_entries)
                {
                    before = _entries.ToArray();
                    _entries.RemoveAll(e => targets.Contains(e.Path, StringComparer.OrdinalIgnoreCase));
                    _entries.AddRange(additions);
                }
                try
                {
                    Save();
                    foreach (var entry in additions)
                    {
                        if (_applied.Contains(entry.Path)) continue;
                        if (!FileService.UndoReceiptStillMatches(entry.Path, entry.Identity)) throw new IOException("The desktop file changed during mapping.");
                        Command(1, entry.Path);
                        _applied.Add(entry.Path);
                    }
                }
                catch
                {
                    foreach (var entry in additions.Where(e => !before.Any(b => b.Path.Equals(e.Path, StringComparison.OrdinalIgnoreCase))))
                    {
                        // Keep a durable receipt if a rollback cannot reveal an
                        // item. Startup can then recover that exact membership.
                        try { Command(2, entry.Path); _applied.Remove(entry.Path); }
                        catch { throw; }
                    }
                    lock (_entries) { _entries.Clear(); _entries.AddRange(before); }
                    Save(); throw;
                }
            });
        }
        finally { _gate.Release(); Changed?.Invoke(); }
    }

    internal async Task<int> UnmapAsync(IEnumerable<string> paths, string? widgetId = null)
    {
        var targets = paths.ToHashSet(StringComparer.OrdinalIgnoreCase);
        await _gate.WaitAsync();
        try
        {
            Load();
            Entry[] entries;
            lock (_entries) entries = _entries.Where(e => targets.Contains(e.Path) && (widgetId is null || e.WidgetId == widgetId)).ToArray();
            await Task.Run(() =>
            {
                foreach (var entry in entries)
                {
                    if (_session != 0) Command(2, entry.Path);
                    _applied.Remove(entry.Path);
                }
                lock (_entries) foreach (var entry in entries) _entries.Remove(entry);
                try { Save(); }
                catch
                {
                    lock (_entries) _entries.AddRange(entries);
                    throw;
                }
            });
            return entries.Length;
        }
        finally { _gate.Release(); Changed?.Invoke(); }
    }

    internal Task<int> RemoveWidgetAsync(string widgetId) => UnmapAsync(GetPaths(widgetId), widgetId);

#if DEBUG
    internal async Task<bool> IsIconVisibleForSmokeAsync(string path)
    {
        await _gate.WaitAsync();
        try
        {
            return await Task.Run(() =>
            {
                EnsureSession();
                int result = DesktopMappingNative.Command(_session, 7, path);
                Marshal.ThrowExceptionForHR(result);
                return result == 0;
            });
        }
        finally { _gate.Release(); }
    }
#endif

    private void OnSettingsChanged() => _ = ReconcileQuietlyAsync();

    private async Task ReconcileQuietlyAsync()
    {
        if (_stopped || !await _gate.WaitAsync(0)) return;
        bool changed = false;
        try
        {
            Load();
            Entry[] entries;
            lock (_entries) entries = _entries.ToArray();
            if (entries.Length == 0) return;
            var owners = _settings.Settings.WidgetLayout.Widgets.Where(w => w.WidgetKind == WidgetKind.File && !w.IsDisabled)
                .Select(w => w.Id).ToHashSet(StringComparer.Ordinal);
            changed = await Task.Run(() => Reconcile(entries, owners));
        }
        catch (Exception ex) { App.Log($"[DesktopMapping] Reconcile deferred: {ex.Message}"); }
        finally { _gate.Release(); if (changed) Changed?.Invoke(); }
    }

    private bool Reconcile(Entry[] entries, HashSet<string> owners)
    {
        bool changed = false;
        foreach (var entry in entries)
        {
            bool valid = FileService.UndoReceiptStillMatches(entry.Path, entry.Identity);
            if (valid && owners.Contains(entry.WidgetId)) continue;
            string? renamed = null;
            if (!valid && owners.Contains(entry.WidgetId))
            {
                // Resolve renames by file ID, never by name/size/timestamp.
                var (user, shared) = FileService.GetDesktopPaths();
                foreach (string root in new[] { user, shared }.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    try { renamed = Directory.EnumerateFileSystemEntries(root).FirstOrDefault(p => FileService.UndoReceiptStillMatches(p, entry.Identity)); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                    if (renamed is not null) break;
                }
            }
            // Install the new parsing name while the old identity filter is
            // still present, so no refresh can reveal a renamed mapped file.
            if (renamed is not null && _session != 0) Command(1, renamed);
            if (_session != 0) Command(2, entry.Path);
            _applied.Remove(entry.Path);
            if (renamed is not null && _session != 0) _applied.Add(renamed);
            lock (_entries)
            {
                _entries.Remove(entry);
                if (renamed is not null) _entries.Add(entry with { Path = renamed });
            }
            changed = true;
        }
        if (changed) Save();
        lock (_entries) entries = _entries.ToArray();
        if (entries.Length == 0) return changed;
        EnsureSession();
        foreach (var entry in entries)
        {
            if (_applied.Contains(entry.Path)) continue;
            Command(1, entry.Path); _applied.Add(entry.Path);
        }
        return changed;
    }

    private void EnsureSession()
    {
        if (_session != 0)
        {
            int result = DesktopMappingNative.Command(_session, 5, "");
            if (result >= 0) return;
            // A live but nonresponsive Explorer keeps its lease. Never create
            // a second callback chain until the first session is detached.
            Marshal.ThrowExceptionForHR(DesktopMappingNative.Close(_session));
            _session = 0; _applied.Clear();
        }
        Marshal.ThrowExceptionForHR(DesktopMappingNative.Open(out _session));
    }

    private void Command(int command, string path) => Marshal.ThrowExceptionForHR(DesktopMappingNative.Command(_session, command, path));

    private void Load()
    {
        if (_loaded) return;
        if (File.Exists(_storePath))
        {
            var document = JsonNode.Parse(File.ReadAllText(_storePath))?.AsObject() ?? throw new IOException("Invalid desktop mapping store.");
            if (document["version"]?.GetValue<int>() != 1 || document["machine"]?.GetValue<string>() != Environment.MachineName)
                throw new IOException("Desktop mappings belong to a different machine or version.");
            var loaded = new List<Entry>();
            foreach (var value in document["entries"]!.AsArray())
            {
                string path = value!["path"]!.GetValue<string>();
                if (!IsDesktopChild(path)) continue;
                loaded.Add(new(value["widget"]!.GetValue<string>(), path, new()
                {
                    VolumeSerialNumber = value["volume"]!.GetValue<ulong>(),
                    FileIdHigh = value["high"]!.GetValue<ulong>(), FileIdLow = value["low"]!.GetValue<ulong>()
                }));
            }
            lock (_entries) _entries.AddRange(loaded);
        }
        _loaded = true;
    }

    private void Save()
    {
        var values = new JsonArray();
        lock (_entries)
            foreach (var entry in _entries) values.Add((JsonNode)new JsonObject
            {
                ["widget"] = entry.WidgetId, ["path"] = entry.Path,
                ["volume"] = entry.Identity.VolumeSerialNumber, ["high"] = entry.Identity.FileIdHigh, ["low"] = entry.Identity.FileIdLow
            });
        var document = new JsonObject { ["version"] = 1, ["machine"] = Environment.MachineName, ["entries"] = values };
        DesktopMappingFileStore.Write(_storePath, document.ToJsonString());
    }

    internal static async Task StopAllAsync()
    {
        DesktopMappingService[] services;
        lock (Live) services = Live.Select(w => w.TryGetTarget(out var s) ? s : null).OfType<DesktopMappingService>().ToArray();
        foreach (var service in services)
        {
            await service._gate.WaitAsync();
            try
            {
                service._stopped = true; service._timer.Dispose();
                service._settings.SettingsChanged -= service.OnSettingsChanged;
                if (service._session != 0)
                {
                    await Task.Run(() => Marshal.ThrowExceptionForHR(DesktopMappingNative.Close(service._session)));
                    service._session = 0; service._applied.Clear();
                }
            }
            finally { service._gate.Release(); }
        }
    }

    internal static unsafe int Drag(string[] paths)
    {
        var handles = paths.Select(Marshal.StringToCoTaskMemUni).ToArray();
        try
        {
            fixed (nint* pointer = handles)
            {
                Marshal.ThrowExceptionForHR(DesktopMappingNative.Drag(pointer, handles.Length, out int outcome));
                return outcome;
            }
        }
        finally { foreach (nint handle in handles) Marshal.FreeCoTaskMem(handle); }
    }

}
