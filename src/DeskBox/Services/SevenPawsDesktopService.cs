using System.Diagnostics;
using System.Buffers;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Encodings.Web;
using System.Security.Cryptography;
using DeskBox.Contracts;
using DeskBox.Core.Persistence;
using System.Text;

namespace DeskBox.Services;

internal sealed partial class SevenPawsDesktopService : IDisposable
{
    private const int ExtendedOutfitBytes = 8 * 1024 * 1024;
    private const int ExtendedPlazaBytes = 4 * 1024 * 1024;
    private static readonly string[] DesktopStyleKeys = ["renderMode", "keyboardLayout", "mouseStyle", "leftMouse"];
    private static readonly TimeSpan SocialSnapshotLifetime = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(12);
    private const string SettingsCommandPrefix = "settings-";
    private const string SettingsNoticesFile = "settings-notices.json";
    internal event Action<CancellationToken>? SettingsRequested;
    private Process? _process;
    private readonly IAuthSession _auth;
    private readonly IAuthenticatedAccountApi _api;
    private CancellationTokenSource? _lifetime;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly object _settingsNoticesGate = new();
    private bool _enabled;
    private string? _account;
    private bool _subscribed;
    private string _settingsSession = Guid.NewGuid().ToString("N");
    internal SevenPawsDesktopService(IAuthSession auth, IAuthenticatedAccountApi api)
    {
        _auth = auth;
        _api = api;
    }
    internal string DataRoot { get; private set; } = Path.Combine(DeskBoxDataPathService.Current.RootPath, "seven-paws", "desktop");
    internal bool IsRunning => _process is { HasExited: false };
    internal uint? DesktopProcessId => IsRunning ? (uint?)_process?.Id : null;

    internal async Task OpenAsync()
    {
        if (!_subscribed)
        {
            _auth.SessionChanged += OnSessionChanged;
            _subscribed = true;
        }
        _enabled = true;
        await RestartForAccountAsync();
    }

    private void OnSessionChanged()
    {
        // Revoke old-account work immediately, before waiting for the process gate.
        if (_account == _auth?.CurrentUser?.Id) return;
        _lifetime?.Cancel();
        App.SafeFireAndForget(RestartForAccountAsync);
    }

    private async Task RestartForAccountAsync()
    {
        await _gate.WaitAsync();
        try
        {
            if (!_enabled) return;
            string? account = _auth?.CurrentUser?.Id;
            if (IsRunning && _account == account && _lifetime is { IsCancellationRequested: false }) return;
            StopProcess();
            _settingsSession = Guid.NewGuid().ToString("N");
            _account = account;
            string root = Path.Combine(DeskBoxDataPathService.Current.RootPath, "seven-paws");
            DataRoot = account is null ? Path.Combine(root, "desktop") : Path.Combine(root, "accounts", Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(account)))[..24]);
            Directory.CreateDirectory(DataRoot);
            lock (_settingsNoticesGate)
            {
                try { SevenPawsFileStore.DeleteCommand(Path.Combine(DataRoot, SettingsNoticesFile)); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                { App.Log($"[SevenPawsDesktop] Clearing settings notices: {error.GetType().Name}"); }
            }
            DeleteInputActivity(DataRoot);
            SevenPawsFileStore.DeleteCommand(Path.Combine(DataRoot, "open-appearance-settings.request"));
            SevenPawsFileStore.DeleteCommand(Path.Combine(DataRoot, WaterReminderRequest));
            SevenPawsFileStore.DeleteCommand(Path.Combine(DataRoot, "water-ledger-request.json"));
            string ownerPath = Path.Combine(root, "legacy-owner.json");
            if (account is not null && !File.Exists(ownerPath))
            {
                foreach (string file in new[] { "settings.json", "cats.json" })
                {
                    string legacy = Path.Combine(root, "desktop", file);
                    string target = Path.Combine(DataRoot, file);
                    if (File.Exists(legacy) && !File.Exists(target)) SevenPawsFileStore.CopyLegacy(legacy, target);
                }
                AtomicWrite(ownerPath, new JsonObject { ["account"] = account }.ToJsonString());
            }
            foreach (string command in Directory.Exists(Path.Combine(DataRoot, "social-commands")) ? Directory.GetFiles(Path.Combine(DataRoot, "social-commands"), "*.json") : [])
                SevenPawsFileStore.DeleteCommand(command);
            ClearWandBridge(DataRoot);
            ResetSketchBridge(DataRoot);
            bool publishBlocked = false;
            TryPublishSocialSnapshot(Path.Combine(DataRoot, "social.json"), new JsonObject
            {
                ["connected"] = false,
                ["message"] = account is null ? "在 Box 中登录后，可直接与其他猫咪串门、送礼和双人专注。" : "正在同步猫咪…"
            }, ref publishBlocked);
            StartProcess();
            _lifetime = new CancellationTokenSource();
            _ = WatchSettingsRequestsAsync(DataRoot, _lifetime.Token);
            _ = RunSocialAsync(DataRoot, account, _lifetime.Token);
            if (account is not null)
            {
                _ = RunWaterSyncAsync(DataRoot, account, _lifetime.Token);
                _ = RunWandPouncesAsync(DataRoot, account, _lifetime.Token);
                _ = RunSketchBridgeAsync(DataRoot, account, _lifetime.Token);
                _ = RunSketchNoticesAsync(DataRoot, account, _lifetime.Token);
            }
        }
        finally { _gate.Release(); }
    }

    private void StartProcess()
    {
        _process?.Dispose();
        _process = null;
        string executable = Path.Combine(AppContext.BaseDirectory, "Assets", "SevenPaws", "native", "喵咪.exe");
        if (!File.Exists(executable)) throw new FileNotFoundException("喵咪桌面程序缺失。", executable);
        SevenPawsFileStore.PrepareDesktopSettings(DataRoot);
        var start = new ProcessStartInfo(executable)
        {
            WorkingDirectory = Path.GetDirectoryName(executable)!,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        start.Environment["DESKBOX_SEVENPAWS_HOME"] = DataRoot;
        start.Environment["DESKBOX_SEVENPAWS_PARENT_PID"] = Environment.ProcessId.ToString();
        start.Environment["DESKBOX_SEVENPAWS_WATER_SYNC"] = _account is null ? "0" : "1";
        start.Environment["WEBVIEW2_USER_DATA_FOLDER"] = Path.Combine(DataRoot, "webview2");
        _process = Process.Start(start) ?? throw new InvalidOperationException("喵咪桌面程序启动失败。");
        App.Log($"[SevenPawsDesktop] Started pid={_process.Id} path={executable}");
    }

    internal void Stop()
    {
        _enabled = false;
        _lifetime?.Cancel();
        // Account restarts and shutdown can run on different threads.
        _gate.Wait();
        try { StopProcess(); }
        finally { _gate.Release(); }
    }

    private void StopProcess()
    {
        _lifetime?.Cancel();
        Process? process = _process;
        _process = null;
        if (process is null) return;
        try { if (!process.HasExited) { process.Kill(entireProcessTree: true); process.WaitForExit(5000); } }
        catch (InvalidOperationException) { }
        finally
        {
            process.Dispose();
        }
    }

    private async Task WatchSettingsRequestsAsync(string root, CancellationToken token)
    {
        string path = Path.Combine(root, "open-box-settings.request");
        while (!token.IsCancellationRequested)
        {
            try
            {
                if (File.Exists(path))
                {
                    long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                    bool recent = new FileInfo(path).Length <= 32 &&
                        long.TryParse(File.ReadAllText(path), out long timestamp) &&
                        timestamp >= now - 15 && timestamp <= now + 1;
                    SevenPawsFileStore.DeleteCommand(path);
                    if (recent) SettingsRequested?.Invoke(token);
                }
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            { App.Log($"[SevenPawsDesktop] Settings navigation: {error.Message}"); }
            try { await Task.Delay(250, token); }
            catch (OperationCanceledException) { break; }
        }
    }

    internal JsonObject ReadSettingsSnapshot()
    {
        string? account = _auth.CurrentUser?.Id;
        string message = !_enabled || !IsRunning ? "请先启用喵咪。" : account is null ? "请在 Box 登录账号。" :
            "猫咪同步暂时中断，正在自动重试…";
        JsonObject state = new() { ["connected"] = false, ["message"] = message };
        string path = Path.Combine(DataRoot, "social.json");
        if (_enabled && IsRunning && account is not null && _account == account && File.Exists(path) &&
            DateTime.UtcNow - File.GetLastWriteTimeUtc(path) < SocialSnapshotLifetime)
        {
            JsonObject? snapshot = ReadObject(path);
            if (snapshot is not null && (snapshot["connected"]?.GetValue<bool>() != true ||
                snapshot["me"]?["user_id"]?.GetValue<string>() == account)) state = snapshot;
        }
        state["box_session"] = _settingsSession;
        return state;
    }

    internal void SubmitSettingsCommand(JsonObject command, string session)
    {
        if (session != _settingsSession || _account is null || _account != _auth.CurrentUser?.Id ||
            ReadSettingsSnapshot()["connected"]?.GetValue<bool>() != true)
            throw new InvalidOperationException("账号或连接已变化，请刷新后重试。");
        string id = command["operation_id"]?.GetValue<string>() ?? "";
        if (id.Length != 32 || !id.All(Uri.IsHexDigit) || Encoding.UTF8.GetByteCount(command.ToJsonString()) > 32768)
            throw new InvalidOperationException("猫咪操作无效。");
        string directory = Path.Combine(DataRoot, "social-commands");
        Directory.CreateDirectory(directory);
        if (Directory.GetFiles(directory, "*.json").Length >= 32)
            throw new InvalidOperationException("请等待之前的操作完成。");
        AtomicWrite(Path.Combine(directory, SettingsCommandPrefix + id + ".json"), command.ToJsonString());
    }

    internal void ShowSettingsNotice(string message)
    {
        if (_enabled && IsRunning && _account == _auth.CurrentUser?.Id)
            WriteSettingsNotice(DataRoot, Guid.NewGuid().ToString("N"), message);
    }

    private void WriteSettingsNotice(string root, string id, string message)
    {
        if (string.IsNullOrWhiteSpace(message)) return;
        string path = Path.Combine(root, SettingsNoticesFile);
        lock (_settingsNoticesGate)
        {
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var list = new JsonArray();
            if (ReadObject(path)?["items"] is JsonArray previous)
            {
                foreach (var item in previous.OfType<JsonObject>().TakeLast(7))
                {
                    if (item["expires_at"] is JsonValue expiry && expiry.TryGetValue<long>(out long expiresAt) && expiresAt > now)
                        list.Add(item.DeepClone());
                }
            }
            JsonNode notice = new JsonObject { ["id"] = id, ["text"] = message, ["expires_at"] = now + 30_000 };
            list.Add(notice);
            try { AtomicWrite(path, new JsonObject { ["items"] = list }.ToJsonString()); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            { App.Log($"[SevenPawsDesktop] Writing settings notice: {error.GetType().Name}"); }
        }
    }

    private async Task RunSocialAsync(string root, string? account, CancellationToken token)
    {
        if (account is null) return;
        string commandsRoot = Path.Combine(root, "social-commands");
        const string desktopFeedPrefix = "desktop-feed-";
        const string desktopPartyPrefix = "desktop-party-";
        var feedWake = System.Threading.Channels.Channel.CreateBounded<bool>(1);
        using var feedWatcher = WatchDesktopCommands();

        FileSystemWatcher? WatchDesktopCommands()
        {
            FileSystemWatcher? watcher = null;
            try
            {
                Directory.CreateDirectory(commandsRoot);
                watcher = new FileSystemWatcher(commandsRoot, "*.json")
                {
                    NotifyFilter = NotifyFilters.FileName
                };
                void WakeForDesktopCommand(object _, FileSystemEventArgs args)
                {
                    if (args.Name is string name && (name.StartsWith(desktopFeedPrefix, StringComparison.Ordinal) ||
                        name.StartsWith(desktopPartyPrefix, StringComparison.Ordinal))) feedWake.Writer.TryWrite(true);
                }
                watcher.Created += WakeForDesktopCommand;
                watcher.Renamed += WakeForDesktopCommand;
                watcher.EnableRaisingEvents = true;
                return watcher;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
            {
                watcher?.Dispose();
                App.Log($"[SevenPawsDesktop] Using polling for desktop commands: {error.GetType().Name}");
                return null;
            }
        }

        JsonObject? snapshot = null;
        JsonObject? pendingPublication = null;
        DateTime publicationReceived = DateTime.MinValue;
        bool publishBlocked = false;
        bool syncInterrupted = false;
        string snapshotPath = Path.Combine(root, "social.json");
        DateTime snapshotReceived = DateTime.MinValue;
        string? activityEpoch = null;
        long activitySequence = -1;
        string message = "";
        int ticks = 10;
        string? resultId = null;
        string? resultMessage = null;
        string? settingsResultId = null;
        var fishFeedingResults = new JsonObject();
        var partyInteractionResults = new JsonObject();
        void RecordResult(string path, JsonObject command, string id, string outcome)
        {
            resultId = id;
            resultMessage = outcome;
            if (id.Length == 32 && Path.GetFileName(path) == SettingsCommandPrefix + id + ".json")
            {
                settingsResultId = id;
                if (!token.IsCancellationRequested && _auth.CurrentUser?.Id == account)
                    WriteSettingsNotice(root, id, outcome);
            }
            if (id.Length != 32) return;
            var results = command["action"]?.GetValue<string>() switch
            {
                "feed_fish" => fishFeedingResults,
                "party_interact" => partyInteractionResults,
                _ => null,
            };
            if (results is null) return;
            results.Remove(id);
            results[id] = outcome;
            if (results.Count > 32) results.Remove(results.First().Key);
        }
        var effectApplications = new JsonObject();
        string directorySearch = "";
        string cachePath = Path.Combine(root, "cloud-baseline.json");
        string pendingOutfitPath = Path.Combine(root, "cloud-outfit-pending.json");
        JsonObject? baseline = ReadObject(cachePath);
        string? pendingOutfitHash = ReadObject(pendingOutfitPath)?["hash"]?.GetValue<string>();
        while (!token.IsCancellationRequested)
        {
            try
            {
                feedWake.Reader.TryRead(out _);
                string[] commands = Directory.Exists(commandsRoot) ? Directory.GetFiles(commandsRoot, "*.json").OrderBy(File.GetCreationTimeUtc).Take(32).ToArray() : [];
                double serverNow = (snapshot?["server_time"]?.GetValue<long>() ?? 0) + Math.Max(0, (DateTime.UtcNow - snapshotReceived).TotalSeconds);
                bool visiting = HasActiveVisit(snapshot, account, serverNow);
                if (!visiting) DeleteInputActivity(root);
                if (++ticks >= (visiting || snapshot?["wand"]?["round"] is JsonObject ? 1 : 5) || commands.Length > 0)
                {
                    ticks = 0;
                    var stateRequest = new JsonObject { ["action"] = "state", ["search"] = directorySearch };
                    JsonObject? activity = visiting && snapshot?["capabilities"]?["visit_input"]?.GetValue<bool>() == true
                        ? ReadInputActivity(root, account, DateTimeOffset.UtcNow.ToUnixTimeSeconds()) : null;
                    if (activity is not null && (activity["epoch"]!.GetValue<string>() != activityEpoch || activity["seq"]!.GetValue<long>() > activitySequence))
                        stateRequest["activity"] = activity.DeepClone();
                    snapshot = await RequestAsync(stateRequest, account, token);
                    snapshotReceived = DateTime.UtcNow;
                    if (stateRequest["activity"] is not null)
                    {
                        activityEpoch = activity!["epoch"]!.GetValue<string>();
                        activitySequence = activity["seq"]!.GetValue<long>();
                    }
                    if (token.IsCancellationRequested) break;
                    JsonObject me = snapshot["me"]!.AsObject();
                    JsonObject local = ReadOutfit(root);
                    string localHash = OutfitHash(local);
                    int remoteRevision = me["revision"]!.GetValue<int>();
                    int knownRevision = baseline?["revision"]?.GetValue<int>() ?? -1;
                    var cloudOutfit = me["outfit"]!.AsObject();
                    int version = AppearanceVersion(snapshot);
                    JsonObject uploadOutfit = OutfitForVersion(local, version);
                    bool dirty = baseline is not null && baseline["hash"]?.GetValue<string>() != OutfitHash(uploadOutfit);
                    bool blocked = !CanSyncOutfit(local, snapshot);
                    bool upload = !blocked && ShouldUploadOutfit(local, cloudOutfit, baseline, pendingOutfitHash, remoteRevision, version);
                    if (blocked)
                    {
                        if (pendingOutfitHash != localHash)
                        {
                            AtomicWrite(pendingOutfitPath, new JsonObject { ["hash"] = localHash }.ToJsonString());
                            pendingOutfitHash = localHash;
                        }
                        message = "外观已保存在本机，等待服务器支持或缩小装扮素材后自动同步。";
                    }
                    else if (upload)
                    {
                        try
                        {
                            if (version >= 9 && remoteRevision > 0 && knownRevision != remoteRevision)
                            {
                                string backupPath = Path.Combine(root, $"outfit-cloud-before-upload-{remoteRevision}.json");
                                if (!File.Exists(backupPath)) AtomicWrite(backupPath, cloudOutfit.ToJsonString());
                            }
                            snapshot = await RequestAsync(new JsonObject { ["action"] = "profile", ["appearance_version"] = version, ["operation_id"] = Guid.NewGuid().ToString("N"), ["revision"] = remoteRevision, ["outfit"] = uploadOutfit }, account, token);
                            snapshotReceived = DateTime.UtcNow;
                            me = snapshot["me"]!.AsObject();
                            // A local edit during the request must remain dirty for the next upload.
                            baseline = new JsonObject { ["revision"] = me["revision"]!.DeepClone(), ["hash"] = OutfitHash(uploadOutfit) };
                        }
                        catch (PetSocialException error)
                        {
                            message = $"外观已保存在本机，同步待重试：{error.Message}";
                        }
                    }
                    else if (knownRevision != remoteRevision)
                    {
                        token.ThrowIfCancellationRequested();
                        if (_auth.CurrentUser?.Id != account) throw new OperationCanceledException(token);
                        if (TryApplyOutfit(root, cloudOutfit, localHash, dirty))
                        {
                            baseline = new JsonObject { ["revision"] = me["revision"]!.DeepClone(), ["hash"] = OutfitHash(OutfitForVersion(ReadOutfit(root), version)) };
                            if (dirty) message = "另一台设备已更新外观；已同步云端版本，本机修改已保留备份。";
                        }
                    }
                    if (baseline is not null && !blocked)
                    {
                        AtomicWrite(cachePath, baseline.ToJsonString());
                        if (pendingOutfitHash is not null && baseline["hash"]?.GetValue<string>() == localHash)
                        {
                            SevenPawsFileStore.DeleteCommand(pendingOutfitPath);
                            pendingOutfitHash = null;
                        }
                    }
                    foreach (string path in commands)
                    {
                        token.ThrowIfCancellationRequested();
                        JsonObject? command = ReadObject(path);
                        if (command is null) continue;
                        string id = command["operation_id"]?.GetValue<string>() ?? "";
                        string? operation = command["action"]?.GetValue<string>();
                        TimeSpan lifetime = operation == "party_interact" ? TimeSpan.FromSeconds(5) : TimeSpan.FromMinutes(2);
                        if (DateTime.UtcNow - File.GetCreationTimeUtc(path) > lifetime)
                        {
                            RecordResult(path, command, id, "操作已过期，请刷新后重试。");
                            SevenPawsFileStore.DeleteCommand(path);
                            continue;
                        }
                        try
                        {
                            if (command["action"]?.GetValue<string>() == "browse") directorySearch = command["search"]?.GetValue<string>() ?? "";
                            if (command["action"]?.GetValue<string>() == "water_nudge") command["owner"] = account;
                            if (command["search"] is null) command["search"] = directorySearch;
                            if (command["action"]?.GetValue<string>() == "profile")
                            {
                                int commandVersion = AppearanceVersion(snapshot);
                                command["appearance_version"] = commandVersion;
                                if (commandVersion >= 9) command.Remove("outfit");
                                else command["outfit"] = snapshot!["me"]!["outfit"]!.DeepClone();
                            }
                            string filename = Path.GetFileName(path);
                            // Keep the creation time of short-lived desktop requests across retries.
                            if (!(operation == "feed_fish" && filename == desktopFeedPrefix + id + ".json") &&
                                !(operation == "party_interact" && filename == desktopPartyPrefix + id + ".json"))
                                AtomicWrite(path, command.ToJsonString());
                            snapshot = await RequestAsync(command, account, token);
                            snapshotReceived = DateTime.UtcNow;
                            RecordResult(path, command, id, "操作成功");
                            if (command["action"]?.GetValue<string>() == "equip" &&
                                command["slot"]?.GetValue<string>() == "effect" &&
                                command["count"] is JsonValue count && count.TryGetValue<int>(out int quantity) &&
                                command["item"]?.GetValue<string>() is "bat" or "bird" or "butterfly" or "jellyfish" or "slime")
                            {
                                string effect = command["item"]!.GetValue<string>();
                                if (quantity > 0) effectApplications[effect] = id;
                                else effectApplications.Remove(effect);
                            }
                            SevenPawsFileStore.DeleteCommand(path);
                        }
                        catch (PetSocialException error)
                        {
                            RecordResult(path, command, id, error.Message);
                            SevenPawsFileStore.DeleteCommand(path);
                        }
                    }
                    message = string.IsNullOrEmpty(message) ? "已同步" : message;
                    snapshot["connected"] = true; snapshot["message"] = message;
                    snapshot["result_id"] = resultId; snapshot["result_message"] = resultMessage;
                    if (effectApplications.Count > 0 && snapshot["me"]?["care"] is JsonObject care)
                        care["effect_applications"] = effectApplications.DeepClone();
                    pendingPublication = snapshot;
                    long receivedMilliseconds = new DateTimeOffset(snapshotReceived).ToUnixTimeMilliseconds();
                    if (snapshot["wand"] is JsonObject wand)
                        wand["received_ms"] = receivedMilliseconds;
                    if (snapshot["party"]?["interactions"] is JsonObject interactions)
                        interactions["received_ms"] = receivedMilliseconds;
                    publicationReceived = snapshotReceived;
                    message = "";
                    if (syncInterrupted) App.Log("[SevenPawsDesktop] Social sync resumed.");
                    syncInterrupted = false;
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { break; }
            catch (Exception error)
            {
                snapshot = null;
                DeleteInputActivity(root);
                if (!token.IsCancellationRequested)
                {
                    if (!syncInterrupted) App.Log($"[SevenPawsDesktop] Social sync interrupted: {error.GetType().Name} (0x{error.HResult:X8})");
                    syncInterrupted = true;
                    pendingPublication = new JsonObject { ["connected"] = false, ["message"] = error is PetSocialException ? error.Message : "暂时无法连接猫咪服务，稍后自动重试。", ["result_id"] = resultId, ["result_message"] = resultMessage };
                    publicationReceived = DateTime.UtcNow;
                }
            }
            // A locked local status file must not stop the worker or replay completed actions.
            if (pendingPublication is not null && DateTime.UtcNow - publicationReceived >= SocialSnapshotLifetime)
                pendingPublication = null;
            if (pendingPublication is not null && fishFeedingResults.Count > 0)
                pendingPublication["fish_feeding_results"] = fishFeedingResults.DeepClone();
            if (pendingPublication is not null && partyInteractionResults.Count > 0)
                pendingPublication["party_interaction_results"] = partyInteractionResults.DeepClone();
            if (pendingPublication is not null && settingsResultId is not null)
                pendingPublication["settings_result_id"] = settingsResultId;
            if (pendingPublication is not null && !token.IsCancellationRequested && _auth.CurrentUser?.Id == account &&
                TryPublishSocialSnapshot(snapshotPath, pendingPublication, ref publishBlocked))
                pendingPublication = null;
            using var wakeDeadline = CancellationTokenSource.CreateLinkedTokenSource(token);
            wakeDeadline.CancelAfter(TimeSpan.FromSeconds(1));
            try { await feedWake.Reader.WaitToReadAsync(wakeDeadline.Token); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { break; }
            catch (OperationCanceledException) when (wakeDeadline.IsCancellationRequested) { }
        }
    }

    private static bool TryPublishSocialSnapshot(string path, JsonObject snapshot, ref bool blocked)
    {
        try { AtomicWrite(path, snapshot.ToJsonString()); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            if (!blocked) App.Log($"[SevenPawsDesktop] Social snapshot write deferred: {error.GetType().Name} (0x{error.HResult:X8})");
            blocked = true;
            return false;
        }
        if (blocked) App.Log("[SevenPawsDesktop] Social snapshot publishing resumed.");
        blocked = false;
        return true;
    }

    internal static bool HasActiveVisit(JsonObject? snapshot, string account, double serverNow)
    {
        if (snapshot?["me"]?["user_id"]?.GetValue<string>() == account &&
            snapshot["party"]?["id"]?.GetValue<string>() is { Length: > 0 } &&
            snapshot["party"]?["members"] is JsonArray members &&
            members.OfType<JsonObject>().Any(member => member["user_id"]?.GetValue<string>() == account) &&
            members.OfType<JsonObject>().Select(member => member["user_id"]?.GetValue<string>())
                .Where(id => !string.IsNullOrEmpty(id)).Distinct(StringComparer.Ordinal).Skip(1).Any()) return true;
        if (!double.IsFinite(serverNow) || snapshot?["me"]?["user_id"]?.GetValue<string>() != account || snapshot?["sessions"] is not JsonArray sessions) return false;
        return sessions.OfType<JsonObject>().Any(session => session["kind"]?.GetValue<string>() == "visit"
            && session["status"]?.GetValue<string>() == "active" && session["expires_at"]?.GetValue<double>() > serverNow
            && !string.IsNullOrEmpty(session["sender"]?.GetValue<string>()) && !string.IsNullOrEmpty(session["recipient"]?.GetValue<string>())
            && session["sender"]?.GetValue<string>() != session["recipient"]?.GetValue<string>()
            && (session["sender"]?.GetValue<string>() == account || session["recipient"]?.GetValue<string>() == account));
    }

    internal static JsonObject? ReadInputActivity(string root, string account, long now)
    {
        try
        {
            string path = Path.Combine(root, "input-activity.json");
            if (!File.Exists(path) || new FileInfo(path).Length > 1024) return null;
            JsonObject? record = ReadObject(path);
            if (record?["user_id"]?.GetValue<string>() != account || record["updated_at"] is not JsonValue updatedValue || !updatedValue.TryGetValue<long>(out long updated)
                || updated > now + 1 || now - updated >= 4 || record["activity"] is not JsonObject activity || activity.Count != 4
                || activity.Any(pair => pair.Key is not ("epoch" or "seq" or "typing" or "mouse"))) return null;
            string? epoch = activity["epoch"]?.GetValue<string>();
            if (epoch is null || epoch.Length != 32 || !epoch.All(Uri.IsHexDigit)
                || activity["seq"] is not JsonValue sequenceValue || !sequenceValue.TryGetValue<long>(out long sequence) || sequence is < 0 or > 9_007_199_254_740_991
                || activity["typing"] is not JsonValue typingValue || !typingValue.TryGetValue<int>(out int typing) || typing is < 0 or > 8
                || activity["mouse"] is not JsonValue mouseValue || !mouseValue.TryGetValue<int>(out int mouse) || mouse is < 0 or > 4) return null;
            return (JsonObject)activity.DeepClone();
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or FormatException or IOException or UnauthorizedAccessException) { return null; }
    }

    private static void DeleteInputActivity(string root)
    {
        try { SevenPawsFileStore.DeleteInputActivity(root); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }

    private async Task<JsonObject> RequestAsync(JsonObject body, string account, CancellationToken token, string path = "../pets/social.php", bool timeSensitive = false)
    {
        if (_auth?.CurrentUser?.Id != account) throw new OperationCanceledException(token);
        byte[] jsonBody = EncodeOutfitJson(body).WrittenSpan.ToArray();
        // The auth client returns on response headers. Keep the deadline active while reading the body.
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(RequestTimeout);
        CancellationToken requestToken = deadline.Token;
        using var response = timeSensitive
            ? await _api.SendForAccountAsync(HttpMethod.Post, path, jsonBody, account, requestToken)
            : await _api.SendAsync(HttpMethod.Post, path, jsonBody, null, requestToken);
        string json = await response.Content.ReadAsStringAsync(requestToken);
        requestToken.ThrowIfCancellationRequested();
        if (_auth?.CurrentUser?.Id != account) throw new OperationCanceledException(token);
        if ((int)response.StatusCode >= 500) throw new HttpRequestException("猫咪服务暂时不可用。");
        JsonObject? result;
        try { result = JsonNode.Parse(json)?.AsObject(); }
        catch (JsonException) { throw new PetSocialException("猫咪服务尚未上线，请稍后再试。"); }
        if (!response.IsSuccessStatusCode) throw new PetSocialException(result?["message"]?.GetValue<string>() ?? "猫咪服务尚未就绪。请稍后重试。");
        return result ?? throw new PetSocialException("猫咪服务返回了无效数据。");
    }

    internal static JsonObject ReadOutfit(string root)
    {
        lock (SevenPawsAppearanceStore.Gate)
        {
        string settingsPath = Path.Combine(root, "settings.json");
        JsonObject? settings = File.Exists(settingsPath) ? JsonNode.Parse(File.ReadAllText(settingsPath))!.AsObject() : null;
        string catsPath = Path.Combine(root, "cats.json");
        JsonArray cats = File.Exists(catsPath) ? JsonNode.Parse(File.ReadAllText(catsPath))!.AsArray() : [];
        var outfit = new JsonObject { ["coat"] = settings?["coat"]?.GetValue<string>() ?? "tuxedo", ["cats"] = cats.DeepClone() };
        var desktop = new JsonObject();
        foreach (string key in DesktopStyleKeys)
            if (settings?[key] is JsonValue value) desktop[key] = value.DeepClone();
        if (desktop.Count > 0) outfit["desktop"] = desktop;
        return outfit;
        }
    }

    internal static void ApplyOutfit(string root, JsonObject outfit)
    {
        lock (SevenPawsAppearanceStore.Gate)
        {
        string settingsPath = Path.Combine(root, "settings.json");
        JsonObject settings = File.Exists(settingsPath) ? JsonNode.Parse(File.ReadAllText(settingsPath))!.AsObject() : new();
        settings["coat"] = outfit["coat"]!.DeepClone();
        if (outfit["desktop"] is JsonObject desktop)
            foreach (string key in DesktopStyleKeys)
                if (desktop[key] is JsonValue value) settings[key] = value.DeepClone();
        AtomicWrite(Path.Combine(root, "cats.json"), outfit["cats"]!.ToJsonString());
        AtomicWrite(Path.Combine(root, "settings.json"), settings.ToJsonString());
        }
    }

    private static int AppearanceVersion(JsonObject? snapshot) =>
        snapshot?["capabilities"]?["outfit_desktop_v1"]?.GetValue<bool>() == true ? 9 :
        snapshot?["capabilities"]?["kuro_character_type"]?.GetValue<bool>() == true ? 8 :
        snapshot?["capabilities"]?["kuro_face_yuumi"]?.GetValue<bool>() == true ? 7 :
        snapshot?["capabilities"]?["kuro_plush_fur_config"]?.GetValue<bool>() == true ? 6 :
        snapshot?["capabilities"]?["kuro_plush_fur"]?.GetValue<bool>() == true ? 5 :
        snapshot?["capabilities"]?["kuro_plaza_parts"]?.GetValue<bool>() == true ? 4 :
        snapshot?["capabilities"]?["kuro_plaza"]?.GetValue<bool>() == true ? 3 :
        snapshot?["capabilities"]?["kuro_appearance_521"]?.GetValue<bool>() == true ? 2 : 1;

    internal static bool CanSyncOutfit(JsonObject outfit, JsonObject? snapshot)
    {
        if (outfit["cats"] is JsonArray cats)
        {
            int version = AppearanceVersion(snapshot);
            foreach (JsonNode? cat in cats)
            {
                if (cat?["kuro"] is JsonObject kuro)
                {
                    if (version < 7 && kuro["faceShape"] is JsonValue faceShape &&
                        faceShape.TryGetValue<string>(out var shape) && shape == "yuumi")
                        return false;
                    if (version < 6 && kuro.Any(property => property.Key != "plushFur" && property.Key.StartsWith("plushFur", StringComparison.Ordinal)))
                        return false;
                    if (version < 5 && kuro.ContainsKey("plushFur"))
                        return false;
                }
                if (cat?["plaza"] is not JsonObject plaza) continue;
                if (version < 8 && plaza.ContainsKey("characterType")) return false;
                bool hasParts = plaza.ContainsKey("customParts2D") || plaza.ContainsKey("customParts3D");
                if (version < (hasParts ? 4 : 3) || EncodeOutfitJson(plaza).WrittenCount > (version >= 9 ? ExtendedPlazaBytes : 24 * 1024))
                    return false;
            }
            if (cats.Count > 16 || EncodeOutfitJson(OutfitForVersion(outfit, version)).WrittenCount > (version >= 9 ? ExtendedOutfitBytes : 63000))
                return false;
        }
        if (AppearanceVersion(snapshot) >= 9 || !HasKuroAppearance(outfit)) return true;
        JsonNode? capabilities = snapshot?["capabilities"];
        if (capabilities?["kuro_appearance_v1"]?.GetValue<bool>() != true) return false;
        return capabilities?["kuro_appearance_521"]?.GetValue<bool>() == true ||
            !outfit["cats"]!.AsArray().Any(cat => cat?["kuro"] is JsonObject kuro &&
                (kuro.ContainsKey("character") || kuro.ContainsKey("eyeCatchlightStyle") || kuro.ContainsKey("tailStyle")));
    }

    private static ArrayBufferWriter<byte> EncodeOutfitJson(JsonNode value)
    {
        var buffer = new ArrayBufferWriter<byte>();
        using var writer = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
        value.WriteTo(writer);
        writer.Flush();
        return buffer;
    }

    private static JsonObject OutfitForVersion(JsonObject outfit, int version)
    {
        var result = outfit.DeepClone().AsObject();
        if (version < 9) result.Remove("desktop");
        return result;
    }

    internal static bool ShouldUploadOutfit(JsonObject local, JsonObject cloud, JsonObject? baseline,
        string? pendingHash, int remoteRevision, int version)
    {
        string localHash = OutfitHash(OutfitForVersion(local, version));
        if (localHash == OutfitHash(OutfitForVersion(cloud, version))) return false;
        if (version >= 9 && pendingHash == localHash) return true;
        if (baseline is not null && (version >= 9 || baseline["revision"]?.GetValue<int>() == remoteRevision))
            return baseline["hash"]?.GetValue<string>() != localHash;

        // Older clients never recorded a baseline when the server rejected Plaza assets.
        // Recover those edits when there is only a default cloud outfit to replace.
        return baseline is null && (remoteRevision == 0 ||
            (version >= 9 && cloud["coat"]?.GetValue<string>() == "tuxedo" &&
             cloud["cats"] is JsonArray { Count: 0 } && cloud["desktop"] is null &&
             local["cats"] is JsonArray { Count: > 0 }));
    }

    internal static bool HasKuroAppearance(JsonObject outfit) => outfit["cats"] is JsonArray cats && cats.Any(cat => cat?["kuro"] is JsonObject);

    internal static bool TryApplyOutfit(string root, JsonObject outfit, string expectedHash, bool backup)
    {
        lock (SevenPawsAppearanceStore.Gate)
        {
            var current = ReadOutfit(root);
            if (OutfitHash(current) != expectedHash) return false;
            if (backup) AtomicWrite(Path.Combine(root, $"outfit-conflict-{DateTime.UtcNow:yyyyMMddHHmmssfff}-{Guid.NewGuid():N}.json"), current.ToJsonString());
            ApplyOutfit(root, outfit);
            return true;
        }
    }
    internal static string OutfitHash(JsonObject outfit)
    {
        static JsonNode? Canonical(JsonNode? node) => node switch
        {
            JsonObject obj => new JsonObject(obj.OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => new KeyValuePair<string, JsonNode?>(p.Key, Canonical(p.Value)))),
            JsonArray array => new JsonArray(array.Select(Canonical).ToArray()),
            _ => node?.DeepClone()
        };
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Canonical(outfit)!.ToJsonString())));
    }
    private static JsonObject? ReadObject(string path)
    {
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete);
            return JsonNode.Parse(stream)?.AsObject();
        }
        catch { return null; }
    }
    internal static void AtomicWrite(string path, string json)
    {
        SevenPawsFileStore.AtomicWrite(path, json);
    }
    private sealed class PetSocialException(string message) : Exception(message);
    public void Dispose()
    {
        if (_auth is not null) _auth.SessionChanged -= OnSessionChanged;
        Stop();
    }
}
