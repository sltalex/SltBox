using System.Text.Json.Nodes;
using DeskBox.Core.Persistence;

namespace DeskBox.Services;

internal sealed partial class SevenPawsDesktopService
{
    private const string WaterReminderRequest = "open-water-reminder.request";

    internal void OpenAppearanceSettings(string session) =>
        OpenLocalWindow(session, "open-appearance-settings.request", "外观设置");

    internal void OpenWaterReminder(string session) =>
        OpenLocalWindow(session, WaterReminderRequest, "喝水提醒");

    private void OpenLocalWindow(string session, string request, string title) => WithAppearanceSession(session, () =>
    {
        if (!IsRunning) throw new InvalidOperationException($"请先开启桌面小猫，再打开{title}。");
        SevenPawsFileStore.AtomicWrite(Path.Combine(DataRoot, request),
            DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture));
    });

    internal JsonObject ReadLocalAppearance()
    {
        _gate.Wait();
        try
        {
            bool available = _enabled && _account == _auth.CurrentUser?.Id;
            var data = available ? SevenPawsAppearanceStore.Read(DataRoot) : new JsonObject { ["settings"] = new JsonObject(), ["cats"] = new JsonArray() };
            data["session"] = _settingsSession;
            data["available"] = available;
            return data;
        }
        finally { _gate.Release(); }
    }
    private void WithAppearanceSession(string session, Action action)
    {
        _gate.Wait();
        try
        {
            if (!_enabled || session != _settingsSession || _account != _auth.CurrentUser?.Id)
                throw new InvalidOperationException("账号已变化或小猫已停用，请重新打开设置。");
            lock (SevenPawsAppearanceStore.Gate) action();
        }
        finally { _gate.Release(); }
    }
    internal void SaveAppearance(JsonObject cat, bool activate, string session) =>
        WithAppearanceSession(session, () => SevenPawsAppearanceStore.Save(DataRoot, cat, activate));
    internal void DeleteAppearance(string id, string session) =>
        WithAppearanceSession(session, () => SevenPawsAppearanceStore.Delete(DataRoot, id));
    internal void UpdateLocalAppearanceSettings(JsonObject patch, string session) => WithAppearanceSession(session, () =>
    {
        var settings = SevenPawsAppearanceStore.Read(DataRoot)["settings"]!.AsObject();
        foreach (var (key, value) in patch)
        {
            if (key is not ("coat" or "renderMode" or "scale" or "opacity" or "alwaysOnTop" or "clickThroughLocked" or "purrPet" or "purrSleep" or "privacyMode" or "leftMouse" or "mouseStyle" or "sleepMinutes" or "idleActions" or "showKeyLabels" or "keyboardLayout"))
                throw new InvalidOperationException("不支持的本机设置。");
            bool valid = key switch
            {
                "coat" => value is JsonValue c && c.TryGetValue<string>(out var coat) &&
                    (new[] { "tuxedo", "orange", "tabby", "calico", "siamese", "black", "white", "blue", "gray-white", "orange-white", "tortie", "cream", "silver" }.Contains(coat) ||
                     SevenPawsAppearanceStore.Read(DataRoot)["cats"]!.AsArray().Any(cat => cat?["id"]?.GetValue<string>() == coat)),
                "renderMode" => value?.ToString() is "2d" or "3d",
                "mouseStyle" => value?.ToString() is "classic" or "critter",
                "keyboardLayout" => value?.ToString() is "65" or "87" or "98" or "104",
                "scale" or "opacity" => value is JsonValue n && n.TryGetValue<double>(out var number) && double.IsFinite(number) && number >= .1 && number <= (key == "scale" ? 1.5 : 1),
                "sleepMinutes" => value is JsonValue i && i.TryGetValue<int>(out var minutes) && minutes is >= 0 and <= 120,
                _ => value is JsonValue b && b.TryGetValue<bool>(out _)
            };
            if (!valid) throw new InvalidOperationException("本机设置参数无效。");
            settings[key] = value?.DeepClone();
        }
        SevenPawsFileStore.AtomicWrite(Path.Combine(DataRoot, "settings.json"), settings.ToJsonString());
    });
}
