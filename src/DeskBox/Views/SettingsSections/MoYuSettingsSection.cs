using DeskBox.Models;
using DeskBox.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace DeskBox.Views.SettingsSections;

public sealed partial class MoYuSettingsSection : UserControl
{
    private readonly TextBlock _status = new() { TextWrapping = TextWrapping.Wrap };
    private readonly TextBlock _actionError = new() { TextWrapping = TextWrapping.Wrap, Visibility = Visibility.Collapsed };
    private readonly ToggleSwitch _wallpaper = new() { Header = "桌面动态壁纸", OffContent = "关闭", OnContent = "开启" };
    private readonly ComboBox _recovery = new() { PlaceholderText = "选择本机恢复副本" };
    private MoYuCoordinator? _pond;
    private bool _rendering;

    public MoYuSettingsSection()
    {
        var sync = new Button { Content = "立即同步" };
        var restore = new Button { Content = "恢复选中副本" };
        var open = new Button { Content = "打开池塘格子" };
        var pause = new Button { Content = "暂停 / 恢复壁纸" };
        var reload = new Button { Content = "重载壁纸" };
        var panel = new Button { Content = "壁纸控制面板" };
        Content = new StackPanel { Spacing = 12, Children =
        {
            new TextBlock { Text = "MoYu 锦鲤池塘", FontSize = 24 },
            open, _wallpaper, new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Children = { pause, reload, panel } },
            _status, _actionError, sync, _recovery, restore
        } };
        Loaded += (_, _) =>
        {
            _pond = App.Current.Services.GetRequiredService<MoYuCoordinator>();
            _pond.Changed += Render;
            Render();
        };
        Unloaded += (_, _) => { if (_pond is { } pond) pond.Changed -= Render; _pond = null; };
        open.Click += async (_, _) => { if (App.Current.WidgetManager is { } manager) await RunAsync(() => manager.SetFeatureWidgetEnabledAsync(WidgetKind.MoYu, true)); };
        _wallpaper.Toggled += async (_, _) =>
        {
            if (_rendering || _pond is not { } pond) return;
            bool enabled = _wallpaper.IsOn;
            _wallpaper.IsEnabled = false;
            try { await RunAsync(() => pond.SetWallpaperAsync(enabled)); }
            finally
            {
                _rendering = true;
                try { _wallpaper.IsOn = pond.WallpaperEnabled; }
                finally { _rendering = false; _wallpaper.IsEnabled = true; }
            }
        };
        pause.Click += async (_, _) => { if (_pond is { } pond) await RunAsync(pond.ToggleWallpaperPauseAsync); };
        reload.Click += async (_, _) => { if (_pond is { } pond) await RunAsync(pond.ReloadWallpaperAsync); };
        panel.Click += async (_, _) => { if (_pond is { } pond) await RunAsync(pond.OpenWallpaperPanelAsync); };
        sync.Click += async (_, _) => { if (_pond is { } pond) await RunAsync(pond.SyncNowAsync); };
        restore.Click += async (_, _) =>
        {
            if (_pond is not { } pond || _recovery.SelectedItem is not ComboBoxItem { Tag: string file }) return;
            string session = pond.Session;
            var confirm = new ContentDialog { XamlRoot = XamlRoot, Title = "恢复池塘存档？", Content = "恢复会替换当前池塘，登录后会同步到账号。", PrimaryButtonText = "恢复", CloseButtonText = "取消" };
            if (await confirm.ShowAsync() == ContentDialogResult.Primary)
                await RunAsync(() => { pond.Restore(file, session); return Task.CompletedTask; });
        };
    }

    private async Task RunAsync(Func<Task> action)
    {
        _actionError.Visibility = Visibility.Collapsed;
        try { await action(); }
        catch (Exception ex)
        {
            _actionError.Text = ex.Message;
            _actionError.Visibility = Visibility.Visible;
        }
    }

    private void Render() => DispatcherQueue.TryEnqueue(() =>
    {
        if (_pond is not { } pond) return;
        _rendering = true;
        try
        {
            _status.Text = pond.Status;
            _wallpaper.IsOn = pond.WallpaperEnabled;
            string? selected = (_recovery.SelectedItem as ComboBoxItem)?.Tag as string;
            _recovery.Items.Clear();
            if (Directory.Exists(pond.RecoveryDirectory))
                foreach (string path in Directory.GetFiles(pond.RecoveryDirectory, "*.json").OrderDescending())
                {
                    var item = new ComboBoxItem { Content = File.GetLastWriteTime(path).ToString("g"), Tag = path };
                    _recovery.Items.Add(item);
                    if (path == selected) _recovery.SelectedItem = item;
                }
        }
        finally { _rendering = false; }
    });
}
