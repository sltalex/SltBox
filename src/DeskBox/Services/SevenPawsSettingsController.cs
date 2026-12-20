using System.Text.Json.Nodes;

namespace DeskBox.Services;

internal sealed class SevenPawsSettingsController(
    Func<JsonObject> read, Action<JsonObject, string> submit, Action<string> notify, Func<DateTimeOffset>? clock = null)
{
    private readonly Func<DateTimeOffset> _clock = clock ?? (() => DateTimeOffset.UtcNow);
    private DateTimeOffset _pendingAt, _receivedAt;
    private string? _account;
    internal JsonObject State { get; private set; } = new();
    internal string Session => State["box_session"]?.GetValue<string>() ?? "";
    internal bool Connected => State["connected"]?.GetValue<bool>() == true && State["me"] is JsonObject;
    internal string? Pending { get; private set; }
    internal string Status => State["message"]?.GetValue<string>() ?? "正在连接小猫服务…";
    internal double ServerNow => (State["server_time"]?.GetValue<long>() ?? 0) + Math.Max(0, (_clock() - _receivedAt).TotalSeconds);
    internal string? FeedFriendFishStopReason(string target)
    {
        if (!Connected) return "猫咪服务暂时不可用，连续投喂已停止。";
        if (Pending is not null) return "请等待上一条鱼干喂食结果。";
        if (State["me"] is not JsonObject me || N(me, "coins") < 3) return "鱼干不足，连续投喂已停止。";
        JsonObject? friend = State["directory"] is JsonArray friends
            ? friends.OfType<JsonObject>().FirstOrDefault(item => item["user_id"]?.GetValue<string>() == target)
            : null;
        if (friend is null) return "猫咪列表已更新，连续投喂已停止。";
        if (N(friend["care"], "hunger") >= 100) return "对方的小猫已经吃饱啦";
        return null;
    }

    internal bool WasSettingsCommandSuccessful(string id) =>
        State["settings_result_id"]?.GetValue<string>() == id &&
        State["settings_result_message"]?.GetValue<string>() == "操作成功";

    private static int N(JsonNode? node, string key) => node?[key]?.GetValue<int>() ?? 0;

    internal bool Refresh()
    {
        JsonObject next = read().DeepClone().AsObject();
        string? account = next["me"]?["user_id"]?.GetValue<string>();
        bool changed = Session != (next["box_session"]?.GetValue<string>() ?? "") ||
            (account is not null && account != _account);
        if (changed) { Pending = null; _account = account; }
        if (next["server_time"]?.GetValue<long>() != State["server_time"]?.GetValue<long>()) _receivedAt = _clock();
        State = next;
        if (Pending is not null && State["settings_result_id"]?.GetValue<string>() == Pending)
            Pending = null;
        else if (Pending is not null && _clock() - _pendingAt > TimeSpan.FromMinutes(2))
        {
            Pending = null;
            notify("操作等待超时，请刷新后确认结果。");
        }
        return changed;
    }

    internal void Send(string action, JsonObject? arguments, string expectedSession)
    {
        Refresh();
        if (Session != expectedSession || !Connected) throw new InvalidOperationException("账号或连接已变化，请刷新后重试。");
        if (Pending is not null) throw new InvalidOperationException("请等待之前的操作完成。");
        var command = arguments?.DeepClone().AsObject() ?? new JsonObject();
        string id = Guid.NewGuid().ToString("N");
        command["action"] = action; command["operation_id"] = id;
        submit(command, Session);
        Pending = id; _pendingAt = _clock();
    }
}
