using System.Text.Json.Nodes;
using DeskBox.Core.Persistence;

namespace DeskBox.Services;

internal sealed partial class SevenPawsDesktopService
{
    private const string ActivityCommandFile = "cat-activities-command.request";
    private const string ActivityStateFile = "cat-activities-state.json";
    private const string ActivityAccessFile = "cat-activities-access.json";
    internal static readonly TimeSpan ActivityCommandTimeout = TimeSpan.FromSeconds(10);
    internal bool HasActivityAccess => _grayTestAccess.IsAllowed;

    private static void ClearActivityBridge(string root)
    {
        SevenPawsFileStore.DeleteCommand(Path.Combine(root, ActivityAccessFile));
        SevenPawsFileStore.DeleteCommand(Path.Combine(root, ActivityCommandFile));
        SevenPawsFileStore.DeleteCommand(Path.Combine(root, ActivityStateFile));
    }

    private void WriteActivityAccess()
    {
        bool allowed = _account == _auth.CurrentUser?.Id && HasActivityAccess;
        AtomicWrite(Path.Combine(DataRoot, ActivityAccessFile), allowed ? "true" : "false");
        if (!allowed)
        {
            SevenPawsFileStore.DeleteCommand(Path.Combine(DataRoot, ActivityCommandFile));
            SevenPawsFileStore.DeleteCommand(Path.Combine(DataRoot, ActivityStateFile));
        }
    }

    private void OnActivityAccessChanged() => App.SafeFireAndForget(UpdateActivityAccessAsync);

    private async Task UpdateActivityAccessAsync()
    {
        await _gate.WaitAsync();
        try { if (_enabled && IsRunning) WriteActivityAccess(); }
        finally { _gate.Release(); }
    }

    internal JsonObject? ReadLocalActivities(out string session, out bool running)
    {
        _gate.Wait();
        try
        {
            session = _settingsSession;
            running = _enabled && IsRunning && _account == _auth.CurrentUser?.Id;
            return running && HasActivityAccess ? ReadActivityState(DataRoot, DateTimeOffset.UtcNow.ToUnixTimeSeconds()) : null;
        }
        finally { _gate.Release(); }
    }

    internal static JsonObject? ReadActivityState(string root, long now)
    {
        string path = Path.Combine(root, ActivityStateFile);
        var file = new FileInfo(path);
        if (!file.Exists || file.Length > 16 * 1024) return null;
        JsonObject? state = ReadObject(path);
        return state?["timestamp"] is JsonValue value && value.TryGetValue<long>(out long timestamp) &&
            timestamp >= now - 15 && timestamp <= now + 1 ? state : null;
    }

    internal string SubmitActivityCommand(string session, string action, string? flavor = null)
    {
        bool valid = action switch
        {
            "exchangeTreat" or "feedTreat" => flavor is "chicken" or "salmon" or "lobster",
            "startFishing" or "stopFishing" or "setFishingCasual" or "setFishingFocus" or
                "startKnitting" or "stopKnitting" or "wearSantaHat" or "removeSantaHat" or
                "wearCrown" or "removeCrown" or "useGoldRod" or "useNormalRod" => flavor is null,
            _ => false
        };
        if (!valid) throw new InvalidOperationException("猫咪玩法操作无效。");
        string id = Guid.NewGuid().ToString("N");
        WithAppearanceSession(session, () =>
        {
            if (!HasActivityAccess) throw new InvalidOperationException("桌面玩法仅向灰测账号开放。");
            if (!IsRunning) throw new InvalidOperationException("请先开启桌面小猫。");
            JsonObject? state = ReadActivityState(DataRoot, DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            if (state?["ready"]?.GetValue<bool>() != true || state["enabled"]?.GetValue<bool>() != true)
                throw new InvalidOperationException("桌面小猫目前无法接收玩法操作。");
            string path = Path.Combine(DataRoot, ActivityCommandFile);
            if (File.Exists(path) && DateTime.UtcNow - File.GetLastWriteTimeUtc(path) < ActivityCommandTimeout)
                throw new InvalidOperationException("请等待之前的玩法操作完成。");
            var command = new JsonObject { ["id"] = id, ["action"] = action };
            if (flavor is not null) command["flavor"] = flavor;
            AtomicWrite(path, command.ToJsonString());
        });
        return id;
    }
}
