using System.Text.Json.Nodes;
using DeskBox.Core.Persistence;

namespace DeskBox.Services;

internal sealed partial class SevenPawsDesktopService
{
    private const string WandBridgeDirectory = "wand-pounces";

    private static void ClearWandBridge(string root)
    {
        string directory = Path.Combine(root, WandBridgeDirectory);
        if (!Directory.Exists(directory)) return;
        foreach (string path in Directory.EnumerateFiles(directory, "*.json"))
            SevenPawsFileStore.DeleteCommand(path);
    }

    internal async Task<JsonObject> ReadWandHistoryAsync(string before, string session)
    {
        string? account = _account;
        if (session != _settingsSession || account is null || _lifetime is not { IsCancellationRequested: false } lifetime)
            throw new InvalidOperationException("猫咪账号已变化，请刷新后重试。");
        var history = await RequestAsync(new JsonObject { ["action"] = "history", ["before"] = before },
            account, lifetime.Token, "../pets/wand.php");
        if (session != _settingsSession) throw new InvalidOperationException("猫咪账号已变化，请刷新后重试。");
        return history;
    }

    internal async Task<JsonObject> ReadWandPodiumAsync(string session)
    {
        string? account = _account;
        if (session != _settingsSession || account is null || _lifetime is not { IsCancellationRequested: false } lifetime)
            throw new OperationCanceledException();
        var podium = await RequestAsync(new JsonObject { ["action"] = "podium" },
            account, lifetime.Token, "../pets/wand.php");
        if (session != _settingsSession) throw new OperationCanceledException();
        return podium;
    }

    internal async Task<JsonObject?> ReadWandPortraitsAsync(JsonArray cats, string session)
    {
        if (session != _settingsSession || _lifetime is not { IsCancellationRequested: false } lifetime)
            return null;
        string request = Path.Combine(DataRoot, "wand-portraits.request.json");
        string reply = Path.Combine(DataRoot, "wand-portraits.reply.json");
        string id = Guid.NewGuid().ToString("N");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(12));
        AtomicWrite(request, new JsonObject { ["id"] = id, ["cats"] = cats.DeepClone() }.ToJsonString());
        try
        {
            while (session == _settingsSession)
            {
                var data = ReadObject(reply);
                if (data?["id"]?.GetValue<string>() == id) return data["images"] as JsonObject;
                await Task.Delay(200, deadline.Token);
            }
            return null;
        }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested) { return null; }
        finally
        {
            try
            {
                if (ReadObject(request)?["id"]?.GetValue<string>() == id)
                    SevenPawsFileStore.DeleteCommand(request);
                if (ReadObject(reply)?["id"]?.GetValue<string>() == id)
                    SevenPawsFileStore.DeleteCommand(reply);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            { App.Log($"[SevenPawsDesktop] Wand portrait cleanup: {error.GetType().Name}"); }
        }
    }

    private async Task RunWandPouncesAsync(string root, string account, CancellationToken token)
    {
        string directory = Path.Combine(root, WandBridgeDirectory);
        while (!token.IsCancellationRequested)
        {
            try
            {
                if (Directory.Exists(directory))
                {
                    foreach (string path in Directory.EnumerateFiles(directory, "*.request.json").Take(4))
                    {
                        token.ThrowIfCancellationRequested();
                        string id = Path.GetFileName(path)[..^".request.json".Length];
                        if (id.Length != 32 || !id.All(Uri.IsHexDigit)) continue;
                        string replyPath = Path.Combine(directory, id + ".reply.json");
                        if (!File.Exists(replyPath))
                        {
                            JsonObject? request = ReadObject(path);
                            JsonObject response;
                            try
                            {
                                if (request is null || DateTime.UtcNow - File.GetLastWriteTimeUtc(path) > TimeSpan.FromSeconds(2))
                                    throw new PetSocialException("这一次扑抓已错过。");
                                request["action"] = "pounce";
                                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
                                deadline.CancelAfter(TimeSpan.FromSeconds(2));
                                response = await RequestAsync(request, account, deadline.Token, "../pets/wand.php", timeSensitive: true);
                            }
                            catch (PetSocialException error) { response = new JsonObject { ["error"] = error.Message }; }
                            catch (AuthApiException) { response = new JsonObject { ["error"] = "请在 Box 中重新登录后再尝试。" }; }
                            catch (Exception error) when (!token.IsCancellationRequested && error is HttpRequestException or OperationCanceledException)
                            { response = new JsonObject { ["error"] = "扑抓回执超时，成绩以本局榜单为准。" }; }
                            token.ThrowIfCancellationRequested();
                            AtomicWrite(replyPath, response.ToJsonString());
                        }
                        SevenPawsFileStore.DeleteCommand(path);
                    }
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { break; }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
            { App.Log($"[SevenPawsDesktop] Wand bridge: {error.GetType().Name}"); }
            try { await Task.Delay(40, token); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { break; }
        }
    }
}
