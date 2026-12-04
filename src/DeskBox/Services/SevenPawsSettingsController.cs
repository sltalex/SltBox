using System.Text.Json.Nodes;

namespace DeskBox.Services;

internal sealed class SevenPawsSettingsController(
    Func<JsonObject> read, Action<JsonObject, string> submit, Func<DateTimeOffset>? clock = null)
{
    private readonly Func<DateTimeOffset> _clock = clock ?? (() => DateTimeOffset.UtcNow);
    private DateTimeOffset _pendingAt, _receivedAt;
    private string? _message;
    private string? _account;
    internal JsonObject State { get; private set; } = new();
    internal string Session => State["box_session"]?.GetValue<string>() ?? "";
    internal bool Connected => State["connected"]?.GetValue<bool>() == true && State["me"] is JsonObject;
    internal string? Pending { get; private set; }
    internal string Status => (Connected ? _message : null) ?? State["message"]?.GetValue<string>() ?? "正在连接小猫服务…";
    internal double ServerNow => (State["server_time"]?.GetValue<long>() ?? 0) + Math.Max(0, (_clock() - _receivedAt).TotalSeconds);

    internal bool Refresh()
    {
        JsonObject next = read().DeepClone().AsObject();
        string? account = next["me"]?["user_id"]?.GetValue<string>();
        bool changed = Session != (next["box_session"]?.GetValue<string>() ?? "") ||
            (account is not null && account != _account);
        if (changed) { Pending = null; _message = null; _account = account; }
        if (next["server_time"]?.GetValue<long>() != State["server_time"]?.GetValue<long>()) _receivedAt = _clock();
        State = next;
        if (Pending is not null && State["result_id"]?.GetValue<string>() == Pending)
        { Pending = null; _message = State["result_message"]?.GetValue<string>() ?? "操作完成"; }
        else if (Pending is not null && _clock() - _pendingAt > TimeSpan.FromMinutes(2))
        { Pending = null; _message = "操作等待超时，请刷新后确认结果。"; }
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
        Pending = id; _pendingAt = _clock(); _message = "正在处理…";
    }
}
