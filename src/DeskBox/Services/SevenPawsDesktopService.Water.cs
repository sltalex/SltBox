using System.Text;
using System.Text.Json.Nodes;
using System.Globalization;
using DeskBox.Core.Persistence;

namespace DeskBox.Services;

internal sealed partial class SevenPawsDesktopService
{
    private static readonly string WaterApiUrl = new UriBuilder(new Uri(new Uri(DeskBoxAuthSession.DefaultApiBaseUrl), "../pets/water.php"))
    {
        Scheme = Uri.UriSchemeHttps,
        Port = -1
    }.Uri.AbsoluteUri;

    private async Task RunWaterSyncAsync(string root, string account, CancellationToken token)
    {
        string outbox = Path.Combine(root, "water-outbox");
        string snapshot = Path.Combine(root, "water-cloud.json");
        string ledgerRequest = Path.Combine(root, "water-ledger-request.json");
        DateTimeOffset nextPoll = DateTimeOffset.MinValue;
        bool wasOnline = false;
        string? lastLedgerId = null;
        while (!token.IsCancellationRequested)
        {
            try
            {
                string[] files = Directory.Exists(outbox)
                    ? Directory.EnumerateFiles(outbox, "*.json").Order(StringComparer.Ordinal).Take(24).ToArray() : [];
                JsonObject? ledger = File.Exists(ledgerRequest) ? ReadObject(ledgerRequest) : null;
                string? ledgerId = ledger?["id"]?.GetValue<string>();
                if (DateTimeOffset.UtcNow >= nextPoll || wasOnline && (files.Length > 0 || ledgerId != lastLedgerId))
                {
                    var ops = new JsonArray();
                    var sent = new Dictionary<string, string>(StringComparer.Ordinal);
                    int bytes = 0;
                    foreach (string file in files)
                    {
                        if (new FileInfo(file).Length > 55_000) continue;
                        var operation = ReadObject(file);
                        if (operation?["id"] is not JsonValue value || !value.TryGetValue<string>(out string? id) ||
                            id is not { Length: 32 }) continue;
                        bytes += Encoding.UTF8.GetByteCount(operation.ToJsonString()) + 1;
                        if (bytes > 60_000) break;
                        if (sent.TryAdd(id, file)) ops.Add((JsonNode)operation);
                    }

                    string today = DateOnly.FromDateTime(DateTime.Now).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                    JsonObject state = await RequestAsync(new JsonObject
                    {
                        ["owner"] = account, ["ops"] = ops, ["version"] = 4, ["today"] = today, ["ledger"] = ledger
                    }, account, token, WaterApiUrl);
                    if (state["entries"] is not JsonArray || state["ack"] is not JsonArray ack || state["nudges"] is not JsonArray)
                        throw new InvalidDataException("喝水服务返回了无效数据。");
                    token.ThrowIfCancellationRequested();
                    state["online"] = true;
                    state["syncedAt"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                    AtomicWrite(snapshot, state.ToJsonString());
                    wasOnline = true;
                    lastLedgerId = ledgerId;
                    nextPoll = DateTimeOffset.UtcNow.AddSeconds(12);
                    foreach (var result in ack)
                    {
                        if (result is JsonValue resultId && resultId.TryGetValue<string>(out string? id) &&
                            id is not null && sent.TryGetValue(id, out string? file)) SevenPawsFileStore.DeleteCommand(file);
                    }
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { break; }
            catch (Exception error)
            {
                if (token.IsCancellationRequested) break;
                if (wasOnline)
                {
                    try
                    {
                        var last = ReadObject(snapshot);
                        if (last is not null)
                        {
                            last["online"] = false;
                            AtomicWrite(snapshot, last.ToJsonString());
                        }
                        wasOnline = false;
                    }
                    catch (Exception cacheError) when (cacheError is IOException or UnauthorizedAccessException) { }
                }
                nextPoll = DateTimeOffset.UtcNow.AddSeconds(15);
                App.Log($"[SevenPawsDesktop] Water sync: {error.GetType().Name}");
            }
            try { await Task.Delay(TimeSpan.FromSeconds(2), token); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { break; }
        }
    }
}
