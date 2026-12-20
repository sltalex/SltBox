using System.Text.Json.Nodes;
using Microsoft.UI.Xaml.Controls;

namespace DeskBox.Views.SettingsSections;

public sealed partial class SevenPawsSettingsSection
{
    private readonly StackPanel _wand = new() { Spacing = 8 };
    private readonly TextBlock _wandCountdown = Text("");
    private readonly HashSet<string> _expandedWandRounds = new(StringComparer.Ordinal);
    private JsonObject? _olderWandHistory;
    private bool _loadingWandHistory;
    private int _wandHistoryVersion;

    private void ResetWandHistory()
    {
        _olderWandHistory = null;
        _expandedWandRounds.Clear();
        _loadingWandHistory = false;
        _wandHistoryVersion++;
    }

    private void UpdateWandCountdown()
    {
        var wand = _editor.State["wand"];
        if (wand is null) return;
        double now = _editor.ServerNow;
        var round = wand["round"];
        long start = round?["starts_at"]?.GetValue<long>() ?? wand["next_party_at"]?.GetValue<long>() ?? 0;
        long end = round?["ends_at"]?.GetValue<long>() ?? 0;
        if (start == 0) return;
        if (round is null && _editor.State["party"] is null)
        {
            _wandCountdown.Text = "整点赛事仅在聚会中开启，每局 5 分钟。";
            return;
        }
        bool active = round is not null && now >= start;
        int seconds = (int)Math.Clamp(Math.Ceiling((active ? end : start) - now), 0, 3600);
        string mode = S(round, "mode") is "practice" or "free" ? "自由逗猫练习" : "整点赛事";
        _wandCountdown.Text = $"{mode}{(active ? "剩余" : "开场倒计时")} {seconds / 60:00}:{seconds % 60:00}";
    }

    private void RenderWand(JsonObject state)
    {
        _wand.Children.Clear();
        if (state["wand"] is not JsonObject wand)
        {
            _wand.Children.Add(Text("逗猫棒赛事服务尚未开放。"));
            return;
        }

        _wand.Children.Add(_wandCountdown);
        UpdateWandCountdown();
        var round = wand["round"];
        if (B(wand, "owned"))
        {
            var training = wand["training"];
            long points = training?["points"]?.GetValue<long>() ?? 0;
            bool freePractice = B(wand, "free_practice");
            _wand.Children.Add(Text(freePractice
                ? "猫咪回家后，右击桌面猫咪，选择「自由逗猫」开始练习。每练满 60 秒，至少出手 8 次并扑中 3 次，可获得 1 点。"
                : "自由逗猫训练服务尚未开放。"));
            int dailyLimit = N(training, "daily_limit");
            _wand.Children.Add(Text($"待分配 {points} 点 · 今日获得 {N(training, "daily_points")}/{(dailyLimit == 0 ? 2 : dailyLimit)} 点"));
            var actions = Actions();
            foreach (var (stat, label, hint) in new[] {
                ("reach", "扑抓范围", "扩大羽毛左右的命中范围。"),
                ("timing", "起扑时机", "让扑抓窗口更早打开。"),
                ("focus", "专注", "延长羽毛准备飞走时的扑抓窗口。"),
                ("tracking", "追踪", "增加羽毛移动时，落点偏向它身后方向的容错。"),
            })
            {
                long level = training?[stat]?.GetValue<long>() ?? 0;
                actions.Children.Add(Command($"{label} {level}  +", "wand_allocate", new JsonObject { ["stat"] = stat }, freePractice && points > 0, hint));
            }
            _wand.Children.Add(actions);
            _wand.Children.Add(Text("属性可以持续加点。等级越高，每点对比赛的提升越小，下局生效。"));
            if (wand["last_practice"] is JsonObject last)
                _wand.Children.Add(Text($"上次练习 · 扑中 {N(last, "catches")}/{N(last, "attempts")} 次 · {(B(last, "cancelled") ? "提前结束" : B(last, "point") ? "获得 1 点" : "本次未获得点数")}"));
        }
        else _wand.Children.Add(Text("在金币商店的玩具分类花 1500 金币解锁练习。聚会赛事免费参加。"));

        if (S(round, "mode") == "party" && round?["rankings"] is JsonArray board)
        {
            _wand.Children.Add(Text("本局排名"));
            AddWandRankings(_wand, board);
        }

        _wand.Children.Add(Text("历史对局"));
        var history = _olderWandHistory ?? wand["history"];
        foreach (var item in Rows(history?["rounds"]))
        {
            string id = S(item, "id");
            long start = item["starts_at"]!.GetValue<long>();
            var scores = new StackPanel { Spacing = 5 };
            AddWandRankings(scores, item["rankings"]);
            var details = new Expander
            {
                Header = DateTimeOffset.FromUnixTimeSeconds(start).ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd HH:mm") + " 场",
                Content = scores,
                IsExpanded = _expandedWandRounds.Contains(id),
                HorizontalAlignment = Microsoft.UI.Xaml.HorizontalAlignment.Stretch,
                HorizontalContentAlignment = Microsoft.UI.Xaml.HorizontalAlignment.Stretch,
            };
            details.Expanding += (_, _) => _expandedWandRounds.Add(id);
            details.Collapsed += (_, _) => _expandedWandRounds.Remove(id);
            _wand.Children.Add(details);
        }
        if (!Rows(history?["rounds"]).Any()) _wand.Children.Add(Text("参加整点赛事后，结算会显示在这里。"));
        var pages = Actions();
        if (_olderWandHistory is not null) pages.Children.Add(Action("返回最新", () => { ResetWandHistory(); RenderWand(_editor.State); }));
        string cursor = S(history, "next_before");
        if (cursor.Length != 0)
        {
            var older = Action(_loadingWandHistory ? "读取中…" : "更早对局", () => _ = LoadOlderWandHistoryAsync(cursor));
            older.IsEnabled = !_loadingWandHistory;
            pages.Children.Add(older);
        }
        if (pages.Children.Count > 0) _wand.Children.Add(pages);
    }

    private static void AddWandRankings(Panel panel, JsonNode? board)
    {
        var table = Table(panel, ("名次", new Microsoft.UI.Xaml.GridLength(58)), ("猫咪", Star()), ("扑中次数", Star()));
        foreach (var cat in Rows(board))
            TableRow(table, Text(N(cat, "rank").ToString()), Text(S(cat, "name")), Text(N(cat, "catches").ToString()));
    }

    private async Task LoadOlderWandHistoryAsync(string before)
    {
        if (_loadingWandHistory) return;
        int version = _wandHistoryVersion;
        _loadingWandHistory = true;
        RenderWand(_editor.State);
        try
        {
            var page = await _service.ReadWandHistoryAsync(before, _editor.Session);
            if (version == _wandHistoryVersion) _olderWandHistory = page;
        }
        catch (OperationCanceledException) { }
        catch (Exception error)
        {
            if (version == _wandHistoryVersion) _showNotice(error.Message);
        }
        finally
        {
            if (version == _wandHistoryVersion) { _loadingWandHistory = false; RenderWand(_editor.State); }
        }
    }
}
