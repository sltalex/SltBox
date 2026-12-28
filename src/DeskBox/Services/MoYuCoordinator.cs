using DeskBox.Contracts;
using DeskBox.Core.Persistence;
using System.Text;
using System.Text.Json.Nodes;

namespace DeskBox.Services;

/// <summary>Owns the sole pond, account fence, durable outbox, and whole-snapshot synchronization.</summary>
internal sealed partial class MoYuCoordinator : IDisposable
{
    private readonly object _gate = new();
    private readonly IAuthSession _auth;
    private readonly IAuthenticatedAccountApi _api;
    private readonly TimeProvider _time;
    private readonly Func<bool> _canAccess;
    private readonly string _root;
    private readonly JsonObject _defaultState;
    private readonly SemaphoreSlim _syncGate = new(1);
    private readonly Dictionary<string, bool> _surfaces = [];
    private CancellationTokenSource _sessionCancellation = new();
    private ITimer? _timer;
    private MoYuStateStore _store = null!;
    private JsonObject _envelope = null!;
    private string? _account;
    private string _session = Guid.NewGuid().ToString("N");
    private long _sequence;
    private string? _source;
    private DateTime _firstDirty, _lastDirty, _lastAttempt, _nextRetry;
    private int _failures;
    private bool _active, _disposed, _locked;
    internal string Status { get; private set; } = "本机存档";
    internal event Action? Changed;
    internal event Action? VisibilityChanged;
    internal JsonObject LocalSettings { get; private set; } = new();
    internal string Session { get { lock (_gate) return _session; } }
    internal bool IsAvailable => _canAccess();
    internal string RecoveryDirectory { get { lock (_gate) return Path.Combine(_store.DirectoryPath, "recovery"); } }

    internal MoYuCoordinator(IAuthSession auth, IAuthenticatedAccountApi api, string? root = null, JsonObject? defaultState = null,
        TimeProvider? time = null, Func<bool>? canAccess = null)
    {
        _auth = auth; _api = api;
        _canAccess = canAccess ?? (() => WidgetRegistry.Default.IsAllowedForCurrentUser(Models.WidgetKind.MoYu));
        _time = time ?? TimeProvider.System;
        _root = root ?? Path.Combine(DeskBoxDataPathService.Current.RootPath, "moyu");
        Directory.CreateDirectory(_root);
        _defaultState = defaultState ?? JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Assets", "MoYu", "default-state.json")))!.AsObject();
        string localPath = Path.Combine(_root, "local.json");
        try
        {
            if (File.Exists(localPath)) LocalSettings = JsonNode.Parse(File.ReadAllText(localPath))!.AsObject();
        }
        catch (Exception ex) when (IsStorageError(ex))
        { App.Log($"[MoYu] Local preferences could not be read: {ex.GetType().Name}"); }
        SwitchAccount();
        _auth.SessionChanged += SwitchAccount;
        Changed += WallpaperStateChanged;
        VisibilityChanged += WallpaperVisibilityChanged;
    }

    private void SwitchAccount()
    {
        lock (_gate)
        {
            if (_disposed) return;
            string? next = _auth.CurrentUser?.Id;
            if (_store is not null && next == _account) return;
            var previous = _sessionCancellation;
            _sessionCancellation = new();
            previous.Cancel(); previous.Dispose();
            _account = next; _session = Guid.NewGuid().ToString("N"); _sequence++; _source = null;
            _store = new MoYuStateStore(_root, _account);
            _envelope = new JsonObject { ["state"] = _defaultState.DeepClone(), ["version"] = 0L };
            _lastAttempt = DateTime.MinValue;
            _nextRetry = DateTime.MinValue;
            _failures = 0;
            _firstDirty = _lastDirty = _time.GetUtcNow().UtcDateTime;
            Status = _account is null ? "游客 · 仅保存在本机" : "等待同步";
            try { _envelope = _store.Read() ?? _envelope; }
            catch (Exception ex) when (IsStorageError(ex))
            {
                Status = "本机存档无法读取 · 原文件已保留";
                App.Log($"[MoYu] Pond save could not be read: {ex.GetType().Name}");
            }
            if (_envelope["rejected"] is not null) Status = "云端拒绝存档 · 本机已保留";
        }
        Changed?.Invoke();
    }

    internal void SetActive(bool active)
    {
        lock (_gate)
        {
            if (_disposed) return;
            active &= IsAvailable;
            if (!active && _active)
            {
                var previous = _sessionCancellation;
                _sessionCancellation = new();
                previous.Cancel(); previous.Dispose();
            }
            _active = active;
            if (active) _timer ??= _time.CreateTimer(_ => Tick(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
            else { _timer?.Dispose(); _timer = null; _wallpaperPaused = false; }
        }
    }

    private void WriteLocalSetting(string key, bool value)
    {
        var next = LocalSettings.DeepClone().AsObject();
        next[key] = value;
        MoYuStateStore.AtomicWrite(Path.Combine(_root, "local.json"), next.ToJsonString());
        LocalSettings = next;
    }

    private void Tick()
    {
        bool due;
        lock (_gate)
        {
            DateTime now = _time.GetUtcNow().UtcDateTime;
            bool dirty = _envelope["pending"] is not null || _envelope["sending"] is not null;
            due = !_disposed && _active && _account is not null && now >= _nextRetry &&
                (dirty ? now - _lastDirty >= TimeSpan.FromSeconds(2) || now - _firstDirty >= TimeSpan.FromSeconds(10)
                       : now - _lastAttempt >= TimeSpan.FromSeconds(30));
        }
        if (due) _ = SyncNowAsync();
    }

    internal JsonObject Message(string type = "state")
    {
        lock (_gate) return new JsonObject { ["type"] = type, ["session"] = _session, ["sequence"] = _sequence,
            ["state"] = _envelope["state"]!.DeepClone(), ["local"] = LocalSettings.DeepClone(), ["source"] = _source };
    }

    internal JsonObject RejectedSave(string source)
    {
        var message = Message("rejected-save");
        message["recipient"] = source;
        return message;
    }

    internal JsonObject? ReceiveSave(JsonObject message)
    {
        string? source = message["source"]?.GetValue<string>();
        if (!Guid.TryParse(source, out _)) return null;
        try
        {
            if (Submit(message["session"]!.GetValue<string>(), message["sequence"]!.GetValue<long>(),
                message["state"]!.AsObject(), message["local"]?.AsObject(), source)) return null;
        }
        catch (Exception ex) when (IsStorageError(ex))
        { App.Log($"[MoYu] Pond save rejected: {ex.GetType().Name}"); }
        return RejectedSave(source!);
    }

    internal bool Submit(string session, long sequence, JsonObject state, JsonObject? local = null, string? source = null)
    {
        MoYuStateStore.Validate(state);
        lock (_gate)
        {
            if (_disposed || !IsAvailable || session != _session || sequence != _sequence) return false;
            if (local is not null)
            {
                var localNext = LocalSettings.DeepClone().AsObject();
                foreach (string key in new[] { "quality", "screenMode", "screenModeSet", "displayMode", "cardCollapsed" })
                    if (local[key] is { } value) localNext[key] = value.DeepClone();
                if (!JsonNode.DeepEquals(localNext, LocalSettings))
                {
                    MoYuStateStore.AtomicWrite(Path.Combine(_root, "local.json"), localNext.ToJsonString());
                    LocalSettings = localNext;
                }
            }
            // Never upload machine layout/performance settings, including imports from older pages.
            foreach (string key in new[] { "quality", "screenMode", "screenModeSet", "displayMode", "cardCollapsed" }) state["pond"]!["settings"]!.AsObject().Remove(key);
            if (!JsonNode.DeepEquals(state, _envelope["state"]))
            {
                DateTime now = _time.GetUtcNow().UtcDateTime;
                if (_envelope["pending"] is null) _firstDirty = now;
                _lastDirty = now;
                var next = _envelope.DeepClone().AsObject();
                next["state"] = state.DeepClone();
                next.Remove("rejected");
                if (_account is not null) next["pending"] = new JsonObject { ["id"] = Guid.NewGuid().ToString("N"), ["state"] = state.DeepClone() };
                _store.Write(next, replacing: true); _envelope = next;
                Status = _account is null ? "游客 · 已保存本机" : "已保存本机 · 待同步";
            }
            // Echo a new sequence even for a no-op so its originating page can send its next edit.
            _sequence++; _source = source;
        }
        Changed?.Invoke(); return true;
    }

    internal async Task SyncNowAsync()
    {
        if (!await _syncGate.WaitAsync(0)) return;
        string? session = null;
        try
        {
            string account; JsonObject? sending; CancellationToken token;
            lock (_gate)
            {
                if (_disposed || !IsAvailable || _account is null) return;
                account = _account; session = _session; token = _sessionCancellation.Token;
                _lastAttempt = _time.GetUtcNow().UtcDateTime;
                if (_envelope["sending"] is null && _envelope["pending"] is not null)
                {
                    var next = _envelope.DeepClone().AsObject();
                    next["sending"] = next["pending"]!.DeepClone();
                    next.Remove("pending");
                    _store.Write(next, replacing: false);
                    _envelope = next;
                }
                sending = _envelope["sending"]?.DeepClone().AsObject();
            }
            JsonObject? body = sending is null ? null : new JsonObject
            {
                ["operation_id"] = sending["id"]!.DeepClone(),
                ["pond_format"] = 2,
                ["state"] = sending["state"]!.DeepClone()
            };
            using var response = await _api.SendAsync(sending is null ? HttpMethod.Get : HttpMethod.Put, "../moyu/state.php",
                body is null ? null : Encoding.UTF8.GetBytes(body.ToJsonString()), null, token);
            if (sending is not null && (int)response.StatusCode is 409 or 413 or 422)
            {
                lock (_gate)
                {
                    token.ThrowIfCancellationRequested();
                    if (_disposed || !IsAvailable || session != _session || account != _auth.CurrentUser?.Id) return;
                    var next = _envelope.DeepClone().AsObject();
                    next.Remove("sending");
                    if (next["pending"] is null) next["rejected"] = true;
                    _store.Write(next, replacing: false);
                    _envelope = next;
                    _nextRetry = _time.GetUtcNow().UtcDateTime.AddSeconds(2);
                    Status = "云端拒绝存档 · 本机已保留";
                }
                Changed?.Invoke();
                return;
            }
            response.EnsureSuccessStatusCode();
            var result = JsonNode.Parse(await response.Content.ReadAsStringAsync(token))!.AsObject();
            lock (_gate)
            {
                token.ThrowIfCancellationRequested();
                if (_disposed || !IsAvailable || session != _session || account != _auth.CurrentUser?.Id || result["user_id"]?.GetValue<string>() != account) return;
                long version = result["version"]!.GetValue<long>();
                long previousVersion = _envelope["version"]?.GetValue<long>() ?? 0;
                if (version < previousVersion || (version == 0 && sending is not null) ||
                    (version > 0 && result["state"] is not JsonObject)) throw new InvalidDataException("Invalid pond cloud version.");
                var next = _envelope.DeepClone().AsObject();
                if (sending is not null) next.Remove("sending");
                bool replaced = false;
                if (next["pending"] is null && next["rejected"] is null &&
                    (sending is not null || version > previousVersion) && result["state"] is JsonObject remote)
                {
                    MoYuStateStore.Validate(remote);
                    replaced = !JsonNode.DeepEquals(next["state"], remote);
                    next["state"] = remote.DeepClone();
                }
                next["version"] = version;
                if (!JsonNode.DeepEquals(next, _envelope)) _store.Write(next, replaced);
                _envelope = next;
                if (replaced) { _sequence++; _source = null; }
                _failures = 0;
                _nextRetry = DateTime.MinValue;
                Status = next["rejected"] is not null ? "云端拒绝存档 · 本机已保留"
                    : next["pending"] is not null ? "本机有新修改 · 待同步"
                    : version == 0 ? "云端暂无存档" : $"已同步 · 版本 {version}";
            }
            Changed?.Invoke();
        }
        catch (OperationCanceledException) when (session != Session) { }
        catch (Exception ex) when (ex is HttpRequestException or AuthApiException or OperationCanceledException || IsStorageError(ex))
        {
            lock (_gate)
            {
                if (_disposed || session != _session) return;
                _nextRetry = _time.GetUtcNow().UtcDateTime.AddSeconds(Math.Min(30, 2 << Math.Min(_failures++, 4)));
                Status = "本机已保留 · 云同步未完成";
            }
            App.Log($"[MoYu] Pond sync deferred: {ex.GetType().Name}");
            Changed?.Invoke();
        }
        finally { _syncGate.Release(); }
    }

    private static bool IsStorageError(Exception ex) => ex is System.Text.Json.JsonException or InvalidDataException
        or IOException or UnauthorizedAccessException or InvalidOperationException or NullReferenceException or FormatException;

    internal void Restore(string file, string session)
    {
        lock (_gate)
        {
            if (_disposed || session != _session) throw new InvalidOperationException("账号会话已变化，请重新选择副本。");
            string full = Path.GetFullPath(file);
            if (!full.StartsWith(Path.GetFullPath(RecoveryDirectory) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("恢复文件不属于当前账号。");
            JsonObject state = JsonNode.Parse(File.ReadAllText(full))!["state"]!.AsObject();
            Submit(_session, _sequence, state);
        }
    }

    internal void SetSurface(string id, bool visible) { lock (_gate) _surfaces[id] = visible; VisibilityChanged?.Invoke(); }
    internal void RemoveSurface(string id) { lock (_gate) _surfaces.Remove(id); VisibilityChanged?.Invoke(); }
    internal bool MayPlayAudio(string id) { lock (_gate) return IsAvailable && !_locked && _surfaces.FirstOrDefault(pair => pair.Value).Key == id; }
    internal bool IsLocked { get { lock (_gate) return _locked; } }
    internal void SetLocked(bool value)
    {
        lock (_gate)
        {
            if (_disposed || _locked == value) return;
            _locked = value;
        }
        VisibilityChanged?.Invoke();
    }

    private bool Stop()
    {
        lock (_gate)
        {
            if (_disposed) return false;
            _disposed = true;
            _sessionCancellation.Cancel();
            _sessionCancellation.Dispose();
            _timer?.Dispose();
        }
        _auth.SessionChanged -= SwitchAccount;
        Changed -= WallpaperStateChanged;
        VisibilityChanged -= WallpaperVisibilityChanged;
        return true;
    }

    internal Task ShutdownAsync() => Stop() ? ApplyWallpaperAsync() : Task.CompletedTask;
    public void Dispose() { _ = ShutdownAsync(); }
}
