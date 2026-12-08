using System.Text.Json.Nodes;
using DeskBox.Services;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace DeskBox.Views.SettingsSections;

public sealed partial class SevenPawsSettingsSection
{
    private static readonly (string Flavor, string Name)[] TreatFlavors =
        [("chicken", "鸡肉"), ("salmon", "三文鱼"), ("lobster", "龙虾")];
    private readonly Dictionary<string, Button> _activityButtons = new();
    private readonly Dictionary<string, TextBlock> _treatCounts = new();
    private readonly TextBlock _activityStatus = Text("等待桌面小猫加载…"), _fishingSummary = Text(""),
        _knittingSummary = Text(""), _equipmentSummary = Text(""), _collectionSummary = Text("");
    private readonly ProgressBar _knittingProgress = new() { Maximum = 90 * 60 };
    private readonly Expander _activityPanel;
    private string _activitySession = "";
    private string? _activityPending, _activityMessage;
    private DateTimeOffset _activityRequestedAt;

    private Expander CreateActivityPanel(SevenPawsDesktopService service)
    {
        var body = new StackPanel { Spacing = 7 };
        body.Children.Add(_activityStatus);

        var fishing = new StackPanel { Spacing = 5 };
        fishing.Children.Add(_fishingSummary);
        var fishingActions = Actions();
        fishingActions.Children.Add(ActivityButton(service, "fishing", "开始钓鱼", "startFishing"));
        fishingActions.Children.Add(ActivityButton(service, "ruleMode", "切换到专注钓鱼", "setFishingFocus"));
        fishing.Children.Add(fishingActions);
        body.Children.Add(Group("钓鱼", fishing));

        var knitting = new StackPanel { Spacing = 5 };
        knitting.Children.Add(_knittingSummary);
        AutomationProperties.SetName(_knittingProgress, "织帽解锁进度");
        knitting.Children.Add(_knittingProgress);
        knitting.Children.Add(ActivityButton(service, "knitting", "开启织帽", "startKnitting"));
        body.Children.Add(Group("织帽", knitting));

        var equipment = new StackPanel { Spacing = 5 };
        equipment.Children.Add(_equipmentSummary);
        var equipmentActions = Actions();
        equipmentActions.Children.Add(ActivityButton(service, "santaHat", "戴上圣诞帽", "wearSantaHat"));
        equipmentActions.Children.Add(ActivityButton(service, "crown", "戴上黄金皇冠", "wearCrown"));
        equipmentActions.Children.Add(ActivityButton(service, "rod", "使用黄金鱼竿", "useGoldRod"));
        equipment.Children.Add(equipmentActions);
        body.Children.Add(Group("玩法装备", equipment));

        var inventory = new StackPanel { Spacing = 5 };
        var table = Table(inventory, ("食材", Star()), ("库存", Star(1.2)), ("操作", Star(2.1)));
        foreach (var (flavor, name) in TreatFlavors)
        {
            var count = Text("—");
            _treatCounts.Add(flavor, count);
            var actions = Actions();
            actions.Children.Add(ActivityButton(service, "exchange." + flavor, "兑换猫条", "exchangeTreat", flavor));
            actions.Children.Add(ActivityButton(service, "feed." + flavor, "喂猫条", "feedTreat", flavor));
            TableRow(table, Text(name), count, actions);
        }
        inventory.Children.Add(_collectionSummary);
        body.Children.Add(Group("钓鱼收获与图鉴", inventory));

        var panel = new Expander
        {
            Header = "桌面玩法（钓鱼、织帽）",
            IsExpanded = false,
            Visibility = Visibility.Collapsed,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Content = body
        };
        AutomationProperties.SetName(panel, "桌面玩法（钓鱼、织帽）");
        return panel;
    }

    private Button ActivityButton(SevenPawsDesktopService service, string key, string label, string action, string? flavor = null)
    {
        var button = Action(label, () =>
        {
            try
            {
                _activityPending = service.SubmitActivityCommand(_activitySession, (string)_activityButtons[key].Tag, flavor);
                _activityRequestedAt = DateTimeOffset.UtcNow;
                _activityMessage = null;
            }
            catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
            { _activityMessage = error.Message; }
            RefreshActivities(service);
        });
        button.Tag = action;
        button.IsEnabled = false;
        _activityButtons.Add(key, button);
        return button;
    }

    private void SetActivityButton(string key, string label, string action, bool enabled)
    {
        Button button = _activityButtons[key];
        button.Content = label;
        button.Tag = action;
        button.IsEnabled = enabled;
    }

    private void RefreshActivities(SevenPawsDesktopService service)
    {
        bool allowed = service.HasActivityAccess;
        _activityPanel.Visibility = allowed ? Visibility.Visible : Visibility.Collapsed;
        if (!allowed)
        {
            _activityPanel.IsExpanded = false;
            _activitySession = "";
            _activityPending = null;
            _activityMessage = null;
            return;
        }
        try
        {
            JsonObject? state = service.ReadLocalActivities(out string session, out bool running);
            if (_activitySession != session)
            {
                _activityPanel.IsExpanded = false;
                _activitySession = session;
                _activityPending = null;
                _activityMessage = null;
            }
            if (_activityPending is not null)
            {
                if (S(state?["result"], "id") == _activityPending)
                {
                    _activityMessage = S(state?["result"], "message", "已完成玩法操作。");
                    _activityPending = null;
                }
                else if (DateTimeOffset.UtcNow - _activityRequestedAt >= SevenPawsDesktopService.ActivityCommandTimeout)
                {
                    _activityPending = null;
                    _activityMessage = "玩法操作响应超时，请检查桌面小猫后重试。";
                }
            }
            bool ready = running && B(state, "ready");
            bool available = ready && B(state, "enabled");
            bool canRun = available && _activityPending is null;
            _activityStatus.Text = _activityPending is not null ? "正在应用玩法设置…" :
                !running ? "请先开启桌面小猫。" : !ready ? "等待桌面小猫加载…" :
                !available ? "小猫已暂停或处于隐私模式，玩法暂不可用。" : _activityMessage ?? "";
            _activityStatus.Visibility = _activityStatus.Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;

            if (!ready)
            {
                _fishingSummary.Text = _knittingSummary.Text = _equipmentSummary.Text = _collectionSummary.Text = "—";
                _knittingProgress.Value = 0;
                foreach (var count in _treatCounts.Values) count.Text = "—";
                foreach (var button in _activityButtons.Values) button.IsEnabled = false;
                return;
            }

            JsonNode? fishing = state?["fishing"];
            JsonNode? knitting = state?["knitting"];
            bool isFishing = B(fishing, "active"), focus = S(fishing, "ruleMode") == "focus";
            _fishingSummary.Text = $"{(isFishing ? "钓鱼中" : "未钓鱼")} · {(focus ? "专注模式" : "休闲模式")}" +
                (focus ? $" · 剩余抛竿 {ActivityCount(fishing, "fishingCasts")} 次 · 输入进度 {ActivityCount(fishing, "typingProgress")}/{Math.Max(1, ActivityCount(fishing, "keysPerCast"))}" : " · 不限抛竿次数");
            SetActivityButton("fishing", isFishing ? "结束钓鱼" : "开始钓鱼", isFishing ? "stopFishing" : "startFishing", canRun);
            SetActivityButton("ruleMode", focus ? "切换到休闲钓鱼" : "切换到专注钓鱼", focus ? "setFishingCasual" : "setFishingFocus", canRun);

            bool supportsKnitting = B(state, "supportsKnitting"), knittingEnabled = B(knitting, "enabled");
            bool santaUnlocked = B(knitting, "santaHatUnlocked"), crownUnlocked = B(fishing, "crownUnlocked"), goldUnlocked = B(fishing, "goldRodUnlocked");
            long seconds = knitting?["totalSeconds"] is JsonValue total && total.TryGetValue<double>(out double elapsed) && double.IsFinite(elapsed)
                ? (long)Math.Clamp(elapsed, 0, 90 * 60 * 99) : 0;
            _knittingProgress.Value = Math.Min(seconds, 90 * 60);
            _knittingSummary.Text = $"{(!supportsKnitting ? "仅支持 3D 猫咪" : knittingEnabled ? "休息时自动织帽" : "已暂停织帽")} · 累计 {seconds / 60} 分 {seconds % 60:00} 秒 · {(santaUnlocked ? "圣诞帽已解锁" : "90 分钟解锁圣诞帽")}";
            SetActivityButton("knitting", knittingEnabled ? "暂停织帽" : "开启织帽", knittingEnabled ? "stopKnitting" : "startKnitting", canRun && supportsKnitting);

            bool wearingSanta = B(knitting, "wearSantaHat"), wearingCrown = B(fishing, "wearCrown"), usingGold = B(fishing, "useGoldRod");
            _equipmentSummary.Text = $"圣诞帽 {(santaUnlocked ? "已解锁" : "未解锁")} · 黄金皇冠 {(crownUnlocked ? "已解锁" : "未解锁")} · 黄金鱼竿 {(goldUnlocked ? "已解锁" : "未解锁")}";
            SetActivityButton("santaHat", wearingSanta ? "摘下圣诞帽" : "戴上圣诞帽", wearingSanta ? "removeSantaHat" : "wearSantaHat", canRun && santaUnlocked);
            SetActivityButton("crown", wearingCrown ? "摘下黄金皇冠" : "戴上黄金皇冠", wearingCrown ? "removeCrown" : "wearCrown", canRun && crownUnlocked);
            SetActivityButton("rod", usingGold ? "换回普通鱼竿" : "使用黄金鱼竿", usingGold ? "useNormalRod" : "useGoldRod", canRun && goldUnlocked);

            foreach (var (flavor, _) in TreatFlavors)
            {
                long ingredients = ActivityCount(fishing?["ingredients"], flavor), treats = ActivityCount(fishing?["treatBag"], flavor);
                _treatCounts[flavor].Text = $"食材 {ingredients} 份\n猫条 {treats} 支";
                _activityButtons["exchange." + flavor].IsEnabled = canRun && ingredients > 0;
                _activityButtons["feed." + flavor].IsEnabled = canRun && treats > 0;
            }
            JsonNode? dex = fishing?["dexCounts"];
            _collectionSummary.Text = $"收获 {ActivityCount(fishing, "caughtCount")} 次 · 完美收竿 {ActivityCount(fishing, "perfectCount")} 次\n" +
                $"图鉴 鸡腿 {ActivityCount(dex, "drumstick")} · 三文鱼 {ActivityCount(dex, "salmon")} · 龙虾 {ActivityCount(dex, "lobster")} · 皇冠 {ActivityCount(dex, "crown")}";
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
        {
            _activityStatus.Text = error.Message;
            _activityStatus.Visibility = Visibility.Visible;
            foreach (var button in _activityButtons.Values) button.IsEnabled = false;
        }
    }

    private static long ActivityCount(JsonNode? node, string key) =>
        node?[key] is JsonValue number && number.TryGetValue<long>(out long count) ? Math.Max(0, count) : 0;
}
