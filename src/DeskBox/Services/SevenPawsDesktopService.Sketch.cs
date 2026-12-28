using System.Text.Json;
using System.Text.Json.Nodes;
using DeskBox.Core.Persistence;

namespace DeskBox.Services;

internal sealed partial class SevenPawsDesktopService
{
    private const string SketchEndpoint = "https://sltbox.2leaves.cn/api/v1/pets/sketch.php";

    private static void ResetSketchBridge(string root)
    {
        string directory = Path.Combine(root, "sketch-bridge");
        if (Directory.Exists(directory))
            foreach (string path in Directory.EnumerateFiles(directory, "*.json")) SevenPawsFileStore.DeleteCommand(path);
        SevenPawsFileStore.DeleteCommand(Path.Combine(root, "sketch-notice.json"));
    }

    private async Task RunSketchNoticesAsync(string root, string account, CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(8));
        do
        {
            try
            {
                var notice = await RequestAsync(new JsonObject { ["action"] = "notice" }, account, token, SketchEndpoint, timeSensitive: true);
                token.ThrowIfCancellationRequested();
                notice["account"] = account;
                AtomicWrite(Path.Combine(root, "sketch-notice.json"), notice.ToJsonString());
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { return; }
            catch (Exception error) when (IsSketchBridgeError(error)) { }
        } while (await WaitForSketchTickAsync(timer, token));
    }

    private async Task RunSketchBridgeAsync(string root, string account, CancellationToken token)
    {
        string directory = Path.Combine(root, "sketch-bridge");
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(150));
        while (await WaitForSketchTickAsync(timer, token))
        {
            try
            {
                if (!Directory.Exists(directory)) continue;
                foreach (string path in Directory.EnumerateFiles(directory, "*.request.json").Take(4))
                {
                    token.ThrowIfCancellationRequested();
                    string id = Path.GetFileName(path)[..^".request.json".Length];
                    if (id.Length != 32 || !id.All(Uri.IsHexDigit)) continue;
                    string reply = Path.Combine(directory, id + ".reply.json");
                    if (!File.Exists(reply))
                    {
                        var request = ReadObject(path);
                        if (request is null || DateTime.UtcNow - File.GetLastWriteTimeUtc(path) > TimeSpan.FromSeconds(14))
                        {
                            SevenPawsFileStore.DeleteCommand(path);
                            continue;
                        }
                        JsonObject result;
                        try { result = await RequestAsync(request, account, token, SketchEndpoint, timeSensitive: true); }
                        catch (PetSocialException error) { result = new JsonObject { ["error"] = error.Message }; }
                        catch (Exception error) when (!token.IsCancellationRequested && IsSketchBridgeError(error))
                        { result = new JsonObject { ["error"] = "暂未收到接力回执，请重试。", ["retry"] = true }; }
                        token.ThrowIfCancellationRequested();
                        if (File.Exists(path)) AtomicWrite(reply, result.ToJsonString());
                    }
                    SevenPawsFileStore.DeleteCommand(path);
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { return; }
            catch (Exception error) when (IsSketchBridgeError(error))
            { App.Log($"[SevenPawsDesktop] Sketch relay bridge: {error.GetType().Name}"); }
        }
    }

    private static bool IsSketchBridgeError(Exception error) => error is IOException or UnauthorizedAccessException
        or JsonException or HttpRequestException or OperationCanceledException or PetSocialException or AuthApiException;

    private static async Task<bool> WaitForSketchTickAsync(PeriodicTimer timer, CancellationToken token)
    {
        try { return await timer.WaitForNextTickAsync(token); }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { return false; }
    }
}
