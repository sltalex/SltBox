using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Storage.Streams;

namespace DeskBox.Views.SettingsSections;

public sealed partial class SevenPawsSettingsSection
{
    private readonly StackPanel _wand = new() { Spacing = 8 };
    private readonly ContentControl _wandPodium = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private readonly TextBlock _wandCountdown = Text("");
    private readonly HashSet<string> _expandedWandRounds = new(StringComparer.Ordinal);
    private JsonObject? _olderWandHistory;
    private bool _loadingWandHistory;
    private int _wandHistoryVersion;
    private string _wandPodiumSession = "";
    private string _wandPodiumKey = "";
    private DateTime _nextWandPodiumRefresh;
    private bool _loadingWandPodium;

    private async Task RefreshWandPodiumAsync()
    {
        string session = _editor.Session;
        if (_wandPodiumSession != session)
        {
            _wandPodiumSession = session;
            _wandPodiumKey = "";
            _wandPodium.Content = null;
            _nextWandPodiumRefresh = DateTime.MinValue;
        }
        if (!_editor.Connected || _editor.State["wand"] is null || _loadingWandPodium ||
            DateTime.UtcNow < _nextWandPodiumRefresh) return;

        _loadingWandPodium = true;
        _nextWandPodiumRefresh = DateTime.UtcNow.AddSeconds(30);
        _wandPodium.Content ??= Text("正在读取本月领奖台…");
        try
        {
            var result = await _service.ReadWandPodiumAsync(session);
            if (session != _wandPodiumSession || session != _editor.Session) return;
            string key = result.ToJsonString();
            if (key == _wandPodiumKey) return;
            var panel = new StackPanel { Spacing = 8 };
            panel.Children.Add(Text($"{S(result, "month")} 领奖台"));
            if (result["leaders"] is not JsonArray leaders) return;
            var cats = leaders.OfType<JsonObject>().Take(3).ToArray();
            if (cats.Length == 0) panel.Children.Add(Text("本月尚无已结算的整点赛事。"));
            var portraits = new List<(string Id, Image Image)>();
            if (cats.Length != 0)
            {
                var podium = new Grid { ColumnSpacing = 8 };
                for (int i = 0; i < 3; i++) podium.ColumnDefinitions.Add(new ColumnDefinition { Width = Star() });
                int[] columns = [1, 0, 2];
                Windows.UI.Color[] medalColors =
                [
                    Windows.UI.Color.FromArgb(255, 226, 181, 70),
                    Windows.UI.Color.FromArgb(255, 177, 189, 202),
                    Windows.UI.Color.FromArgb(255, 203, 150, 111),
                ];
                for (int i = 0; i < cats.Length && i < columns.Length; i++)
                {
                    var cat = cats[i];
                    string name = S(cat, "name");
                    var image = new Image { Height = 92, Stretch = Stretch.Uniform };
                    AutomationProperties.SetName(image, $"{name}的猫咪形象");
                    portraits.Add((S(cat, "user_id"), image));
                    var details = new StackPanel { Spacing = 4 };
                    details.Children.Add(image);
                    foreach (string text in new[] { name, $"第一名 {N(cat, "wins")} 次" })
                    {
                        var label = Text(text);
                        label.TextAlignment = TextAlignment.Center;
                        details.Children.Add(label);
                    }
                    var rank = Text((i + 1).ToString());
                    rank.FontSize = 19;
                    rank.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
                    rank.Foreground = new SolidColorBrush(Windows.UI.Color.FromArgb(255, 37, 32, 26));
                    rank.HorizontalAlignment = HorizontalAlignment.Center;
                    rank.VerticalAlignment = VerticalAlignment.Center;
                    details.Children.Add(new Border
                    {
                        Height = 56 - i * 12, CornerRadius = new CornerRadius(7, 7, 0, 0),
                        Background = new SolidColorBrush(medalColors[i]), Child = rank,
                    });
                    var card = new Border { Padding = new Thickness(4, 0, 4, 0), VerticalAlignment = VerticalAlignment.Bottom, Child = details };
                    Grid.SetColumn(card, columns[i]);
                    podium.Children.Add(card);
                }
                panel.Children.Add(podium);
            }

            _wandPodium.Content = panel;
            if (portraits.Count > 0)
            {
                var images = await _service.ReadWandPortraitsAsync(leaders, session);
                if (session != _wandPodiumSession || session != _editor.Session) return;
                foreach (var (id, image) in portraits)
                {
                    const string prefix = "data:image/png;base64,";
                    string png = S(images, id);
                    if (!png.StartsWith(prefix, StringComparison.Ordinal)) continue;
                    using var stream = new InMemoryRandomAccessStream();
                    using var writer = new DataWriter(stream);
                    writer.WriteBytes(Convert.FromBase64String(png[prefix.Length..]));
                    await writer.StoreAsync();
                    writer.DetachStream();
                    stream.Seek(0);
                    var bitmap = new BitmapImage();
                    await bitmap.SetSourceAsync(stream);
                    image.Source = bitmap;
                    image.Visibility = Visibility.Visible;
                }
            }
            if (portraits.All(item => item.Image.Source is not null)) _wandPodiumKey = key;
        }
        catch (OperationCanceledException) { }
        catch (Exception error)
        {
            if (session == _wandPodiumSession && _wandPodium.Content is not StackPanel)
                _wandPodium.Content = Text("本月领奖台暂不可用。");
            App.Log($"[SevenPawsDesktop] Wand podium: {error.GetType().Name}");
        }
        finally { _loadingWandPodium = false; }
    }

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
            var goal = wand["free_practice_goal"];
            int minAttempts = goal?["min_attempts"]?.GetValue<int>() ?? 8;
            string hitRequirement = goal?["max_catches"]?.GetValue<int>() is int maxCatches
                ? $"扑中少于 {maxCatches + 1} 次" : "至少扑中 3 次";
            _wand.Children.Add(Text(freePractice
                ? $"猫咪回家后，右击桌面猫咪，选择「自由逗猫」开始练习。练满 60 秒、至少出手 {minAttempts} 次且{hitRequirement}，可获得 1 点可分配属性值。"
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

        _wand.Children.Add(_wandPodium);
        _wand.Children.Add(Text("历史对局"));
        var history = _olderWandHistory ?? wand["history"];
        foreach (var item in Rows(history?["rounds"]))
        {
            string id = S(item, "id");
            long start = item["starts_at"]!.GetValue<long>();
            var scores = new StackPanel { Spacing = 5 };
            AddWandRankings(scores, item["rankings"], historical: true);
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

    private static void AddWandRankings(Panel panel, JsonNode? board, bool historical = false)
    {
        var columns = new List<(string Title, Microsoft.UI.Xaml.GridLength Width)>
        {
            ("名次", new Microsoft.UI.Xaml.GridLength(58)), ("猫咪", Star()),
            (historical ? "本次扑中次数" : "扑中次数", Star()),
        };
        if (historical) columns.Add(("本月获得第一名", Star(1.3)));
        var table = Table(panel, columns.ToArray());
        foreach (var cat in Rows(board))
        {
            var cells = new List<Microsoft.UI.Xaml.FrameworkElement>
            {
                Text(N(cat, "rank").ToString()), Text(S(cat, "name")), Text(N(cat, "catches").ToString()),
            };
            if (historical)
            {
                long? firstPlaces = cat["monthly_first_places"]?.GetValue<long>();
                cells.Add(Text(firstPlaces is null ? "—" : $"{firstPlaces} 次"));
            }
            TableRow(table, cells.ToArray());
        }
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
