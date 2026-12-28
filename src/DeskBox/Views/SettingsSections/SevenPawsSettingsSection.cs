using System.Text.Json.Nodes;
using CommunityToolkit.WinUI.Controls;
using DeskBox.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace DeskBox.Views.SettingsSections;

public sealed partial class SevenPawsSettingsSection : UserControl
{
    private readonly SevenPawsSettingsController _editor;
    private readonly SevenPawsDesktopService _service;
    private readonly Action<string> _showNotice;
    private readonly DispatcherTimer _timer = new() { Interval = TimeSpan.FromSeconds(1) };
    private readonly TextBlock _status = Text("");
    private readonly TextBox _name = new() { PlaceholderText = "给猫咪起个名字", MaxLength = 40, HorizontalAlignment = HorizontalAlignment.Stretch };
    private readonly TextBox _search = new() { PlaceholderText = "搜索账号、猫咪名字或猫咪码", MaxLength = 80, HorizontalAlignment = HorizontalAlignment.Stretch };
    private readonly StackPanel _account = new() { Spacing = 6 }, _care = new() { Spacing = 6 },
        _directory = new() { Spacing = 6 }, _shop = new() { Spacing = 6 }, _rewards = new() { Spacing = 6 },
        _sessions = new() { Spacing = 6 }, _events = new() { Spacing = 6 }, _online = new() { Spacing = 10 };
    private readonly List<(TextBlock Text, double Deadline)> _countdowns = [];
    private string? _heldFeedTarget;
    private Microsoft.UI.Xaml.Input.PointerRoutedEventArgs? _heldFeedEvent;
    private bool _feedingContinuously;
    private bool _suppressFeedClick;
    private readonly ContentControl _onlineHost = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch };
    private bool _active;
    private bool _wandTabSelected;
    private int _shopCategory;
    private string _renderKey = "", _formSession = "", _identity = "";

    public SevenPawsSettingsSection()
    {
        var service = _service = App.Current.Services.GetRequiredService<SevenPawsDesktopService>();
        _showNotice = service.ShowSettingsNotice;
        _editor = new(service.ReadSettingsSnapshot, service.SubmitSettingsCommand, _showNotice);
        Resources.MergedDictionaries.Add(new ResourceDictionary { Source = new Uri("ms-appx:///Styles/SettingsOverviewResources.xaml") });
        AutomationProperties.SetName(_name, "猫咪名字"); AutomationProperties.SetName(_search, "搜索猫咪");
        _name.KeyDown += (_, e) => { if (e.Key == Windows.System.VirtualKey.Enter) SaveName(); };
        _search.KeyDown += (_, e) => { if (e.Key == Windows.System.VirtualKey.Enter) Browse(); };
        var root = new StackPanel { Spacing = 8 };
        void OpenLocalWindow(Action<string> open)
        {
            try
            {
                var local = service.ReadLocalAppearance();
                open(S(local, "session"));
            }
            catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException)
            { _showNotice(error.Message); }
        }
        var localActions = Actions();
        var appearance = Action("猫咪外观设置", () => OpenLocalWindow(service.OpenAppearanceSettings));
        AutomationProperties.SetName(appearance, "猫咪外观设置");
        localActions.Children.Add(appearance);
        localActions.Children.Add(Action("喝水提醒", () => OpenLocalWindow(service.OpenWaterReminder)));
        root.Children.Add(localActions);
        var status = new Grid { ColumnSpacing = 8 };
        status.ColumnDefinitions.Add(new ColumnDefinition { Width = Star() });
        status.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        _status.VerticalAlignment = VerticalAlignment.Center;
        var refresh = Action("刷新", Refresh); Grid.SetColumn(refresh, 1);
        status.Children.Add(_status); status.Children.Add(refresh); root.Children.Add(status);
        var identity = new StackPanel { Spacing = 6 };
        identity.Children.Add(_account); identity.Children.Add(Form(_name, Action("保存名字", SaveName)));
        var overview = new Grid { ColumnSpacing = 10 };
        overview.ColumnDefinitions.Add(new ColumnDefinition { Width = Star() });
        overview.ColumnDefinitions.Add(new ColumnDefinition { Width = Star() });
        overview.Children.Add(Group("猫咪资料", identity));
        var care = Group("陪伴与成长", _care); Grid.SetColumn(care, 1); overview.Children.Add(care);
        _online.Children.Add(overview);
        var browse = new StackPanel { Spacing = 6 };
        browse.Children.Add(Form(_search, Action("查找", Browse))); browse.Children.Add(_directory);
        var tabs = CreateTabs("小猫功能");
        foreach (var (title, body) in new[]
        {
            ("大家的小猫", browse), ("金币商店", _shop), ("成长礼物", _rewards), ("最近互动", _events), ("逗猫棒", _wand)
        })
        {
            tabs.TabItems.Add(new TabViewItem
            {
                Header = title, IsClosable = false, HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Content = new Border { Padding = new Thickness(10, 8, 10, 8), Child = body }
            });
        }
        tabs.SelectedIndex = 0;
        tabs.SelectionChanged += (_, _) =>
        {
            _wandTabSelected = tabs.SelectedItem is TabViewItem { Content: Border { Child: var body } } && body == _wand;
            if (_active && _wandTabSelected) _ = RefreshWandPodiumAsync();
        };
        _online.Children.Add(tabs);
        _online.Children.Add(Group("正在陪伴", _sessions));
        _onlineHost.Content = _online; root.Children.Add(_onlineHost); Content = root;
        _timer.Tick += (_, _) => Refresh();
        Loaded += (_, _) => { if (_active) { Refresh(); _timer.Start(); } };
        AddHandler(UIElement.PointerReleasedEvent, new Microsoft.UI.Xaml.Input.PointerEventHandler(PanelPointerReleased), true);
        AddHandler(UIElement.PointerCanceledEvent, new Microsoft.UI.Xaml.Input.PointerEventHandler(PanelPointerCanceled), true);
        AddHandler(UIElement.PointerCaptureLostEvent, new Microsoft.UI.Xaml.Input.PointerEventHandler(PanelPointerCanceled), true);
        Unloaded += (_, _) => { StopContinuousFeed(); _timer.Stop(); };
    }

    private static TabView CreateTabs(string name)
    {
        var tabs = new TabView
        {
            IsAddTabButtonVisible = false, CanDragTabs = false, CanReorderTabs = false,
            TabWidthMode = TabViewWidthMode.SizeToContent,
            HorizontalContentAlignment = HorizontalAlignment.Stretch
        };
        void UpdateTabColors()
        {
            var resources = Application.Current.Resources;
            tabs.Resources["TabViewItemHeaderBackground"] = resources["ControlFillColorSecondaryBrush"];
            tabs.Resources["TabViewItemHeaderBackgroundPointerOver"] = resources["ControlFillColorTertiaryBrush"];
            tabs.Resources["TabViewItemHeaderBackgroundPressed"] = resources["ControlFillColorQuarternaryBrush"];
            tabs.Resources["TabViewItemHeaderBackgroundSelected"] = resources["AccentFillColorDefaultBrush"];
            tabs.Resources["TabViewItemHeaderForegroundSelected"] = resources["TextOnAccentFillColorPrimaryBrush"];
        }
        UpdateTabColors();
        tabs.ActualThemeChanged += (_, _) => UpdateTabColors();
        AutomationProperties.SetName(tabs, name);
        return tabs;
    }

    internal void SetActive(bool active)
    {
        _active = active;
        if (active) { Refresh(); _timer.Start(); }
        else { StopContinuousFeed(); _timer.Stop(); }
    }

    private static TextBlock Text(string value) => new() { Text = value, FontSize = 13, TextWrapping = TextWrapping.Wrap };
    private static GridLength Star(double value = 1) => new(value, GridUnitType.Star);
    private static string S(JsonNode? node, string key, string fallback = "") => node?[key]?.GetValue<string>() ?? fallback;
    private static int N(JsonNode? node, string key) => node?[key]?.GetValue<int>() ?? 0;
    private static bool B(JsonNode? node, string key) => node?[key]?.GetValue<bool>() == true;
    private static IEnumerable<JsonNode> Rows(JsonNode? node) => node is JsonArray items ? items.OfType<JsonNode>() : [];
    private static Button Action(string label, Action action)
    {
        var button = new Button { Content = label, FontSize = 12, MinHeight = 28, Padding = new Thickness(8, 3, 8, 3) };
        button.Click += (_, _) => action(); return button;
    }
    private static Grid Form(TextBox input, Button button)
    {
        var grid = new Grid { ColumnSpacing = 8 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(button, 1); grid.Children.Add(input); grid.Children.Add(button); return grid;
    }
    private static Border Group(string title, StackPanel body)
    {
        var heading = Text(title); heading.FontSize = 14; heading.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
        var content = new StackPanel { Spacing = 6 }; content.Children.Add(heading); content.Children.Add(body);
        return new Border
        {
            Padding = new Thickness(10, 8, 10, 8), CornerRadius = new CornerRadius(6),
            Background = Application.Current.Resources["CardBackgroundFillColorDefaultBrush"] as Brush,
            BorderBrush = Application.Current.Resources["CardStrokeColorDefaultBrush"] as Brush,
            BorderThickness = new Thickness(1), Child = content
        };
    }
    private static WrapPanel Actions() => new() { Orientation = Orientation.Horizontal, HorizontalSpacing = 4, VerticalSpacing = 4 };
    private static StackPanel Details(string title, string description)
    {
        var content = new StackPanel { Spacing = 2 };
        content.Children.Add(Text(title));
        if (!string.IsNullOrEmpty(description)) { var note = Text(description); note.FontSize = 12; note.Opacity = .7; content.Children.Add(note); }
        return content;
    }
    private static Grid Table(Panel parent, params (string Title, GridLength Width)[] columns)
    {
        var table = new Grid { HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var column in columns) table.ColumnDefinitions.Add(new ColumnDefinition { Width = column.Width });
        var headers = columns.Select(column =>
        {
            var header = Text(column.Title); header.FontSize = 12; header.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold; header.Opacity = .7;
            return (FrameworkElement)header;
        }).ToArray();
        TableRow(table, headers); parent.Children.Add(table); return table;
    }
    private static void TableRow(Grid table, params FrameworkElement[] cells)
    {
        int row = table.RowDefinitions.Count;
        table.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto, MinHeight = 30 });
        var line = new Border
        {
            BorderBrush = Application.Current.Resources["CardStrokeColorDefaultBrush"] as Brush,
            BorderThickness = new Thickness(0, 0, 0, 1), IsHitTestVisible = false
        };
        Grid.SetRow(line, row); Grid.SetColumnSpan(line, table.ColumnDefinitions.Count); table.Children.Add(line);
        for (int column = 0; column < cells.Length; column++)
        {
            var cell = new Border { Padding = new Thickness(6, 5, 6, 5), Child = cells[column], VerticalAlignment = VerticalAlignment.Center };
            Grid.SetRow(cell, row); Grid.SetColumn(cell, column); table.Children.Add(cell);
        }
    }
    private static void EmptyRow(Grid table, string message)
    {
        int row = table.RowDefinitions.Count;
        table.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var text = Text(message); text.Margin = new Thickness(6, 8, 6, 4); text.Opacity = .7;
        Grid.SetRow(text, row); Grid.SetColumnSpan(text, table.ColumnDefinitions.Count); table.Children.Add(text);
    }
    private Button Command(string label, string action, JsonObject? args = null, bool enabled = true, string? hint = null)
    {
        string session = _editor.Session;
        var button = Action(label, () => Send(action, args, session)); button.IsEnabled = enabled;
        if (!string.IsNullOrEmpty(hint)) ToolTipService.SetToolTip(button, hint);
        return button;
    }
    private Button FeedFishCommand(JsonObject args, bool enabled, string hint)
    {
        string target = S(args, "target");
        string session = _editor.Session;
        var button = Action("喂鱼干", () => Send("feed_friend_fish", args, session));
        button.IsEnabled = enabled;
        ToolTipService.SetToolTip(button, hint);
        button.MinWidth = 78;
        button.Tag = target;
        button.AddHandler(UIElement.PointerPressedEvent, new Microsoft.UI.Xaml.Input.PointerEventHandler(FeedFishPointerPressed), true);
        button.Click += (_, _) =>
        {
            if (_suppressFeedClick) { _suppressFeedClick = false; return; }
            if (button.Tag is string target) Send("feed_friend_fish", new JsonObject { ["target"] = target }, _formSession);
        };
        return button;
    }

    private void FeedFishPointerPressed(object sender, Microsoft.UI.Xaml.Input.PointerRoutedEventArgs e)
    {
        if (e.Pointer.PointerDeviceType.ToString() != "Mouse" ||
            !e.GetCurrentPoint(this).Properties.IsLeftButtonPressed ||
            sender is not Button button || button.Tag is not string target)
            return;

        e.Handled = true;
        if (_heldFeedEvent is not null) return;
        if (_editor.FeedFriendFishStopReason(target) is { } reason)
        {
            _showNotice(reason);
            return;
        }

        if (!CapturePointer(e.Pointer)) return;
        _suppressFeedClick = true;
        _heldFeedEvent = e;
        _heldFeedTarget = target;
        _ = FeedFishWhileHeldAsync(target, _formSession);
    }

    private async Task FeedFishWhileHeldAsync(string target, string session)
    {
        if (_feedingContinuously) return;
        _feedingContinuously = true;
        try
        {
            while (_heldFeedTarget == target && _active && _formSession == session)
            {
                if (_editor.FeedFriendFishStopReason(target) is { } reason)
                {
                    StopContinuousFeed();
                    if (reason != "请等待上一条鱼干喂食结果。") _showNotice(reason);
                    return;
                }

                Send("feed_friend_fish", new JsonObject { ["target"] = target }, session);
                string? operation = _editor.Pending;
                if (operation is null)
                {
                    StopContinuousFeed();
                    return;
                }

                DateTimeOffset deadline = DateTimeOffset.UtcNow.AddMinutes(2);
                while (_heldFeedTarget == target && _editor.Pending == operation && DateTimeOffset.UtcNow < deadline)
                {
                    await Task.Delay(100);
                    Refresh();
                }

                if (_heldFeedTarget != target) return;
                Refresh();
                if (_editor.Pending is not null || !_editor.WasSettingsCommandSuccessful(operation))
                {
                    StopContinuousFeed();
                    return;
                }
                await Task.Delay(120);
            }
        }
        finally { _feedingContinuously = false; }
    }

    private void PanelPointerReleased(object sender, Microsoft.UI.Xaml.Input.PointerRoutedEventArgs e)
    {
        if (_heldFeedEvent?.Pointer.PointerId != e.Pointer.PointerId) return;
        e.Handled = true;
        StopContinuousFeed();
        DispatcherQueue.TryEnqueue(() => _suppressFeedClick = false);
    }

    private void PanelPointerCanceled(object sender, Microsoft.UI.Xaml.Input.PointerRoutedEventArgs e)
    {
        if (_heldFeedEvent?.Pointer.PointerId != e.Pointer.PointerId) return;
        StopContinuousFeed();
        _suppressFeedClick = false;
    }

    private void StopContinuousFeed()
    {
        var pointer = _heldFeedEvent?.Pointer;
        _heldFeedEvent = null;
        _heldFeedTarget = null;
        if (pointer is not null) ReleasePointerCapture(pointer);
    }
    private void SaveName()
    {
        if (_editor.State["me"] is not JsonObject me) return;
        if (string.IsNullOrWhiteSpace(_name.Text)) { _showNotice("请输入猫咪名字。"); return; }
        Send("profile", new JsonObject { ["name"] = _name.Text.Trim(), ["revision"] = me["revision"]?.DeepClone() }, _formSession);
    }
    private void Browse() => Send("browse", new JsonObject { ["search"] = _search.Text.Trim() }, _formSession);
    private void Send(string action, JsonObject? args, string session)
    {
        try { _editor.Send(action, args, session); }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException or System.Text.Json.JsonException) { _showNotice(error.Message); }
        Refresh();
    }
    private void Refresh()
    {
        if (!_active) return;
        try
        {
            _editor.Refresh();
            string identity = _editor.Session + ":" + S(_editor.State["me"], "user_id");
            if (_identity != identity) { StopContinuousFeed(); _identity = identity; _name.Text = ""; _search.Text = ""; _paletteItem = ""; _paletteDrafts.Clear(); ResetWandHistory(); }
            _formSession = _editor.Session; _status.Text = _editor.Status;
            _online.Visibility = _editor.Connected ? Visibility.Visible : Visibility.Collapsed;
            _onlineHost.IsEnabled = _editor.Pending is null || _heldFeedEvent is not null;
            var content = _editor.State.DeepClone().AsObject();
            foreach (string key in new[] { "server_time", "message", "result_id", "result_message", "settings_result_id", "input_activity", "visit_roster" }) content.Remove(key);
            if (content["wand"] is JsonObject wand)
            {
                wand.Remove("server_ms"); wand.Remove("received_ms");
                (wand["round"] as JsonObject)?.Remove("beats");
            }
            int playRest = (int)Math.Ceiling(Math.Max(0, N(_editor.State["me"]?["care"], "last_play_at") + 600 - _editor.ServerNow) / 60);
            string keyValue = content.ToJsonString() + ":" + playRest + ":" + (long)(_editor.ServerNow + 8 * 3600) / 86400;
            if (_renderKey != keyValue) { _renderKey = keyValue; Render(); }
            foreach (var item in _countdowns)
            {
                int seconds = (int)Math.Clamp(Math.Ceiling(item.Deadline - _editor.ServerNow), 0, 86400);
                item.Text.Text = $"剩余 {seconds / 60:00}:{seconds % 60:00}";
            }
            UpdateWandCountdown();
            if (_wandTabSelected) _ = RefreshWandPodiumAsync();
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
        { _status.Text = error.Message; _onlineHost.IsEnabled = false; }
    }
    private void Render()
    {
        foreach (var panel in new[] { _account, _care, _directory, _shop, _rewards, _sessions, _events }) panel.Children.Clear();
        _countdowns.Clear();
        if (!_editor.Connected || _editor.State["me"] is not JsonObject me) return;
        var state = _editor.State;
        _account.Children.Add(Details(S(me, "name"), $"猫咪码 {S(me, "friend_code")} · 鱼干 {N(me, "coins")}"));
        string today = DateTimeOffset.FromUnixTimeSeconds((long)_editor.ServerNow).ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd");
        bool claimed = S(me, "reward_day") == today;
        _account.Children.Add(Command(claimed ? "今日奖励已领取" : "领取今日 5 鱼干", "daily", enabled: !claimed));
        var local = Text("外观随账号同步；位置、大小和键盘弹字保留本机设置。"); local.FontSize = 12; local.Opacity = .7; _account.Children.Add(local);
        RenderCare(state, me); RenderDirectory(state, me); RenderShop(state, me);
        RenderRewards(state, me); RenderSessions(state, me); RenderEvents(state, me);
        RenderWand(state);
    }
    private void RenderCare(JsonObject state, JsonObject me)
    {
        if (me["care"] is not JsonObject care) { _care.Children.Add(Text("等待成长数据…")); return; }
        _care.Children.Add(Text($"Lv.{N(care, "level")}　饱食 {N(care, "hunger")}/100　心情 {N(care, "mood")}/100"));
        var progress = new ProgressBar { Maximum = Math.Max(1, N(care, "level_goal")), Value = N(care, "level_progress") };
        AutomationProperties.SetName(progress, "升级进度"); _care.Children.Add(progress);
        int meals = N(state["inventory"], "fish_meal");
        _care.Children.Add(Text($"距离升级还需 {Math.Max(0, N(care, "level_goal") - N(care, "level_progress"))} 经验 · 小鱼饭 {meals} 份 · 鱼干 {N(me, "coins")} 条"));
        var actions = Actions();
        actions.Children.Add(Command("喂一份小鱼饭", "feed", enabled: meals > 0 && N(care, "hunger") < 100, hint: "消耗 1 份小鱼饭，饱食 +25、心情 +5、经验 +10"));
        int rest = (int)Math.Max(0, N(care, "last_play_at") + 600 - _editor.ServerNow);
        actions.Children.Add(Command(rest > 0 ? $"休息 {Math.Ceiling(rest / 60d)} 分钟后陪玩" : "玩毛线球", "play", enabled: N(state["inventory"], "wool_ball") > 0 && rest == 0));
        _care.Children.Add(actions);
        var hint = Text("每小时饱食 −5、心情 −2，离线也会下降，不掉级。双人专注完成：10 鱼干、15 经验。");
        hint.FontSize = 12; hint.Opacity = .7; _care.Children.Add(hint);
    }
    private void RenderDirectory(JsonObject state, JsonObject me)
    {
        JsonNode[] active = Rows(state["sessions"]).Where(s => S(s, "status") == "active").ToArray();
        string party = S(state["party"], "id");
        JsonNode[] members = Rows(state["party"]?["members"]).ToArray();
        int capacity = Math.Max(2, N(state, "party_capacity"));
        bool supported = B(state["capabilities"], "party");
        _directory.Children.Add(Text(party.Length > 0
            ? $"聚会中 · {members.Length}/{capacity} 只猫咪。每 3 分钟饱食 −1，每分钟心情 +1。"
            : "选择在线猫咪开始或加入聚会。每只猫咪聚满 15 分钟，回家可获得宝箱。"));
        JsonNode[] cats = Rows(state["directory"]).ToArray();
        var table = Table(_directory, ("猫咪 / 账号", Star(.8)), ("等级", new GridLength(64)), ("饱食", new GridLength(58)), ("状态", Star(.6)), ("操作", Star(5.8)));
        if (cats.Length == 0) EmptyRow(table, "暂时没有找到小猫。对方在 Box 开启小猫并登录后会出现在这里。");
        foreach (var cat in cats)
        {
            string target = S(cat, "user_id"), presence = S(cat, "presence");
            string otherParty = S(cat, "party_id");
            bool together = party.Length > 0 && party == otherParty;
            string status = presence == "offline" ? "离线" : otherParty.Length > 0 ? $"聚会中 · {N(cat, "party_size")} 只" : presence == "online" ? "在线" : "忙碌 · 陪伴中";
            var args = new JsonObject { ["target"] = target };
            string reason = !supported ? "等待聚会服务更新" : presence == "offline" ? "对方尚未上线" : together ? "已在同一聚会"
                : party.Length > 0 && otherParty.Length > 0 ? "请先回家，再加入另一场聚会"
                : Math.Max(members.Length, N(cat, "party_size")) >= capacity ? "聚会已满" : "";
            int hunger = N(cat["care"], "hunger");
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
            var feedFish = FeedFishCommand(args, N(me, "coins") >= 3 && hunger < 100,
                hunger >= 100 ? "对方的小猫已经吃饱啦" : "按住连续喂食，每条消耗 3 条鱼干；对方饱食 +10，自己的心情 +1");
            feedFish.Tag = target;
            actions.Children.Add(feedFish);
            if (B(state, "water_nudges_available")) actions.Children.Add(Command("提醒喝水", "water_nudge", args));
            actions.Children.Add(Command("聚会", "party_join", args, reason == "", reason));
            actions.Children.Add(Command("一起专注", "focus", args, presence != "offline" && !active.Any(s => S(s, "kind") == "focus")));
            if (together || active.Any(s => S(s["other"], "user_id") == target))
            { actions.Children.Add(Command("挥爪", "wave", args)); actions.Children.Add(Command("击掌", "highfive", args)); }
            var level = Text($"Lv.{N(cat["care"], "level")}");
            level.TextWrapping = TextWrapping.NoWrap;
            TableRow(table, Details(S(cat, "name"), S(cat, "username", "Box 账号")), level, Text($"{hunger}/100"), Text(status), actions);
        }
        if (B(state, "directory_more")) _directory.Children.Add(Text("显示前 50 只小猫，可输入账号或名字查找更多。"));
    }
    private void RenderShop(JsonObject state, JsonObject me)
    {
        var wallet = state["account_wallet"];
        _shop.Children.Add(Text(B(wallet, "initialized") ? $"账户金币余额：{N(wallet, "coins")}" : "请先在 Box 水族箱中初始化账户金币钱包。"));
        var hint = Text("与水族箱、树装饰共用金币。动物可装备多只，数量设为 0 即卸下。"); hint.FontSize = 12; hint.Opacity = .7; _shop.Children.Add(hint);
        var categories = CreateTabs("金币商店分类");
        foreach (var (title, category) in new[] { ("食品", "food"), ("玩具", "toy"), ("特效", "effect") })
        {
            var body = new StackPanel { Spacing = 6 };
            var table = Table(body, ("商品", Star(1.1)), ("说明", Star(1.7)), ("金币", new GridLength(64)), ("拥有", new GridLength(44)), ("操作", Star(1.6)));
            foreach (var item in Rows(state["shop"]).Where(item => (S(item, "kind") == category || category == "effect" && (S(item, "kind") == "impact" || S(item, "kind") == "cursor")) && S(item, "id") != "bell_badge"))
            {
                string id = S(item, "id"); int owned = N(state["inventory"], id), price = N(item, "price");
                var actions = Actions();
                bool repeatable = B(item, "repeatable");
                bool canBuy = B(wallet, "initialized") && S(wallet, "currency") == "account_coins" && N(wallet, "coins") >= price && (category == "food" || repeatable ? owned < 99 : owned == 0);
                actions.Children.Add(Command(repeatable && owned > 0 ? "再买一只" : category != "food" && owned > 0 ? "已拥有" : "购买", "buy", new JsonObject { ["item"] = id, ["currency"] = "account_coins" }, canBuy, $"使用 {price} 账户金币购买"));
                if (owned > 0 && EffectPaletteDefaults.ContainsKey(id))
                    actions.Children.Add(Action("配置", () => TogglePalette(id, me)));
                if (repeatable && owned > 0)
                {
                    bool equipped = me["care"]?["effects"] is JsonArray active && active.Any(effect => effect?.GetValue<string>() == id);
                    var quantity = new NumberBox { Minimum = 0, Maximum = owned, SmallChange = 1,
                        Value = equipped ? me["care"]?["effect_counts"]?[id]?.GetValue<int>() ?? 1 : 0,
                        Width = 44, MinWidth = 0, Padding = new Thickness(4),
                        SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Hidden };
                    AutomationProperties.SetName(quantity, $"{S(item, "name")}装备数量");
                    var args = new JsonObject { ["slot"] = "effect", ["item"] = id, ["count"] = (int)quantity.Value };
                    quantity.ValueChanged += (_, _) => args["count"] = double.IsFinite(quantity.Value) ? (int)Math.Clamp(Math.Round(quantity.Value), 0, owned) : 0;
                    actions.Children.Add(quantity);
                    actions.Children.Add(Command("应用数量", "equip", args));
                    actions.Children.Add(Command("卸下", "equip", new JsonObject { ["slot"] = "effect", ["item"] = id, ["count"] = 0 }, equipped));
                }
                else if (category == "effect" && owned > 0) actions.Children.Add(Equip(me, S(item, "kind"), id));
                string description = id switch
                {
                    "star_glow" => "星光环绕小猫",
                    "hit_spark" => "敲键时迸出火花",
                    "bat" or "bird" or "butterfly" or "jellyfish" => "在小猫身后活动",
                    "slime" => "在小猫身旁弹跳",
                    "ground_slam" => "点击鼠标时震击",
                    "fireflies" => "在小猫周围飞舞发光",
                    _ => S(item, "description")
                };
                TableRow(table, Text(S(item, "name")), Text(description), Text(price.ToString()), Text(owned.ToString()), actions);
                if (owned > 0 && _paletteItem == id) AddPaletteEditor(table, id);
            }
            if (table.RowDefinitions.Count == 1) EmptyRow(table, $"暂无{title}商品。");
            categories.TabItems.Add(new TabViewItem
            {
                Header = title, IsClosable = false, HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Content = new Border { Padding = new Thickness(0, 8, 0, 0), Child = body }
            });
        }
        categories.SelectedIndex = _shopCategory;
        categories.SelectionChanged += (_, _) => { if (categories.SelectedIndex >= 0) _shopCategory = categories.SelectedIndex; };
        _shop.Children.Add(categories);
    }
    private Button Equip(JsonObject me, string kind, string id)
    {
        bool equipped = kind == "effect" && me["care"]?["effects"] is JsonArray effects
            ? effects.Any(effect => effect?.GetValue<string>() == id) : S(me["care"], kind) == id;
        var args = new JsonObject { ["slot"] = kind, ["item"] = kind == "effect" ? id : equipped ? "" : id };
        if (kind == "effect") args["enabled"] = !equipped;
        return Command(equipped ? "卸下" : "装备", "equip", args);
    }
    private void RenderRewards(JsonObject state, JsonObject me)
    {
        var table = Table(_rewards, ("礼物", Star(1.1)), ("等级", new GridLength(46)), ("说明", Star(1.7)), ("状态", new GridLength(64)), ("操作", Star()));
        foreach (var reward in Rows(state["rewards"]))
        {
            string id = S(reward, "id"), kind = S(reward, "kind");
            bool unlocked = N(me["care"], "level") >= N(reward, "level") && N(state["inventory"], id) > 0;
            FrameworkElement action = unlocked ? kind == "automatic" ? Text("已自动启用") : kind == "action" ? Command("表演", "celebrate") : Equip(me, kind, id) : Text("—");
            TableRow(table, Text(S(reward, "name")), Text($"Lv.{N(reward, "level")}"), Text(S(reward, "description")), Text(unlocked ? "已解锁" : "未解锁"), action);
        }
        if (table.RowDefinitions.Count == 1) EmptyRow(table, "升级自动获得成长礼物，无需花费金币。");
    }
    private void RenderSessions(JsonObject state, JsonObject me)
    {
        var table = Table(_sessions, ("猫咪", Star(1.2)), ("陪伴类型", Star(1.3)), ("剩余时间", Star()), ("操作", Star(1.2)));
        if (state["party"] is JsonObject party)
        {
            string names = string.Join("、", Rows(party["members"]).Select(member => S(member, "name")));
            var eligibility = Text("");
            _countdowns.Add((eligibility, (party["joined_at"]?.GetValue<double>() ?? 0) + 900));
            TableRow(table, Text(names), Text("聚会 · 宝箱达标倒计时"), eligibility,
                Command("回家", "party_leave", new JsonObject { ["party"] = S(party, "id") }));
        }
        foreach (var session in Rows(state["sessions"]).Where(s => S(s, "status") == "active"))
        {
            bool visit = S(session, "kind") == "visit", incoming = S(session, "recipient") == S(me, "user_id");
            var countdown = Text(""); _countdowns.Add((countdown, session["expires_at"]?.GetValue<double>() ?? 0));
            TableRow(table, Text(S(session["other"], "name")), Text(visit ? incoming ? "来你桌面串门" : "去对方桌面串门" : "双人专注"), countdown,
                Command(visit ? incoming ? "结束来访" : "回家" : "结束陪伴", "session_end", new JsonObject { ["session"] = S(session, "id") }));
        }
        if (table.RowDefinitions.Count == 1) EmptyRow(table, "暂无陪伴。聚会满 15 分钟回家可获得宝箱，双人专注 25 分钟。");
    }
    private void RenderEvents(JsonObject state, JsonObject me)
    {
        var table = Table(_events, ("时间", new GridLength(100)), ("猫咪", Star()), ("互动内容", Star(2.6)));
        foreach (var item in Rows(state["events"]).OrderByDescending(item => item["created_at"]?.GetValue<long>() ?? 0).Take(8))
        {
            string sender = S(item, "sender"), recipient = S(item, "recipient"), kind = S(item, "kind"), otherId = sender == S(me, "user_id") ? recipient : sender;
            var other = Rows(state["directory"]).FirstOrDefault(c => S(c, "user_id") == otherId) ?? Rows(state["sessions"]).Select(s => s["other"]).FirstOrDefault(c => S(c, "user_id") == otherId);
            string name = sender == recipient ? S(me, "name") : S(other, "name", S(item, sender == S(me, "user_id") ? "recipient_name" : "sender_name", "另一只小猫"));
            string description = kind switch
            {
                "gift" => recipient == S(me, "user_id") ? "送来 3 鱼干" : "收到你的 3 鱼干", "feed_friend_fish" => "喂了一条鱼干 · +10 饱食，喂食者心情 +1", "wave" => "一起挥爪", "highfive" => "一起击掌",
                "water_nudge" => recipient == S(me, "user_id") ? "提醒你喝水" : "收到你的喝水提醒",
                "water_reply" => recipient == S(me, "user_id") ? "回复已喝水" : "收到你的喝水回执",
                "water_clink" => recipient == S(me, "user_id") ? "和你碰了杯" : "收到你的碰杯",
                "feed" => "吃了一份小鱼饭 · +10 经验", "feed_fish" => "吃了一条鱼干 · +5 经验", "play" => "玩毛线球 · +5 经验",
                "focus_done" => "专注完成 · +10 鱼干 / +15 经验", "visit_start" => "开始串门", "party_start" => "开始聚会", "party_home" => "聚会后回家", "party_hungry" => "肚子饿了，自动回家", "focus_start" => "开始双人专注", "celebrate" => "表演开心转圈",
                "reward_2" => "Lv.2 解锁开心转圈", "reward_3" => "Lv.3 获得贴心伙伴称号", "reward_5" => "Lv.5 获得爱心环绕特效", _ => kind
            };
            string date = DateTimeOffset.FromUnixTimeSeconds(item["created_at"]?.GetValue<long>() ?? 0).ToLocalTime().ToString("M/d HH:mm");
            TableRow(table, Text(date), Text(name), Text(description));
        }
        if (table.RowDefinitions.Count == 1) EmptyRow(table, "暂无互动记录。");
    }
}
