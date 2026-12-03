using System.Text.Json.Nodes;
using DeskBox.Models;
using DeskBox.Services;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;

namespace DeskBox.Controls.WidgetContents;

internal sealed class MoYuWidgetContentAdapter(WidgetConfig config, MoYuCoordinator pond)
    : WidgetContentAdapterBase(config, () => new MoYuView(pond))
{
    private bool _visible, _occluded, _compact;
    public override Task InitializeAsync() => ((MoYuView)View).InitializeAsync();
    public override Task RefreshAsync() { if (MaterializedView is MoYuView view) view.Reload(); return Task.CompletedTask; }
    public override void OnWindowVisibilityChanged(bool visible) { _visible = visible; Update(); }
    public override void OnWindowOcclusionChanged(bool occluded) { _occluded = occluded; Update(); }
    public override void OnCompactStateChanged(bool collapsed) { _compact = collapsed; Update(); }
    protected override void OnViewMaterialized(FrameworkElement view) => Update();
    private void Update() { if (MaterializedView is MoYuView view) view.SetVisible(_visible && !_occluded && !_compact); }
    protected override void Dispose(bool disposing) { if (MaterializedView is MoYuView view) view.Dispose(); }
}

internal sealed partial class MoYuView : Grid, IDisposable
{
    private const string Host = "deskbox-moyu.local";
    private static readonly Uri Entry = new($"https://{Host}/index.html");
    private readonly MoYuCoordinator _pond;
    private readonly WebView2 _web = new();
    private readonly TextBlock _error = new() { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(16), Visibility = Visibility.Collapsed };
    private readonly string _id = Guid.NewGuid().ToString("N");
    private bool _disposed, _ready, _visible;
    private long _lastSequence = -1;
    private Task? _initialization;

    internal MoYuView(MoYuCoordinator pond)
    {
        _pond = pond;
        Children.Add(_web);
        Children.Add(_error);
        _pond.Changed += StateChanged;
        _pond.VisibilityChanged += VisibilityChanged;
        Loaded += (_, _) => ApplyVisibility();
        Unloaded += (_, _) => ApplyVisibility();
    }

    internal Task InitializeAsync() => _initialization ??= InitializeCoreAsync();

    private async Task InitializeCoreAsync()
    {
        try
        {
            if (!_pond.IsAvailable) throw new InvalidOperationException("锦鲤池塘仅向灰度测试用户开放。");
            string assets = Path.Combine(AppContext.BaseDirectory, "Assets", "MoYu", "web");
            if (!File.Exists(Path.Combine(assets, "index.html"))) throw new FileNotFoundException("MoYu web assets are missing.");
            string profile = Path.Combine(DeskBoxDataPathService.Current.RootPath, "moyu", "widget-webview");
            var environment = await CoreWebView2Environment.CreateWithOptionsAsync(null, profile, null);
            if (_disposed || !_pond.IsAvailable) return;
            await _web.EnsureCoreWebView2Async(environment);
            if (_disposed || !_pond.IsAvailable) return;
            var core = _web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.SetVirtualHostNameToFolderMapping(Host, assets, CoreWebView2HostResourceAccessKind.DenyCors);
            core.NavigationStarting += (_, args) => { args.Cancel = args.Uri != Entry.AbsoluteUri; if (!args.Cancel) _ready = false; };
            core.NavigationCompleted += (_, args) => { if (!args.IsSuccess) Fail($"页面载入失败：{args.WebErrorStatus}"); };
            core.NewWindowRequested += (_, args) => args.Handled = true;
            core.ProcessFailed += (_, args) => Fail($"网页进程异常：{args.ProcessFailedKind}");
            core.WebMessageReceived += OnMessage;
            await core.AddScriptToExecuteOnDocumentCreatedAsync("if(top===self)window.__boxHosted=true;");
            if (!_disposed && _pond.IsAvailable) _web.Source = Entry;
        }
        catch (Exception ex) { Fail(ex.Message); }
    }

    private void OnMessage(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (_disposed || !_pond.IsAvailable || args.Source != Entry.AbsoluteUri) return;
        try
        {
            var message = JsonNode.Parse(args.TryGetWebMessageAsString())!.AsObject();
            switch (message["type"]?.GetValue<string>())
            {
                case "load": _ = SendAsync(_pond.Message()); break;
                case "ready":
                    if (!_ready) App.Log("[MoYu] Pond widget page ready.");
                    _ready = true; _lastSequence = -1; _error.Visibility = Visibility.Collapsed;
                    StateChanged(); VisibilityChanged();
                    break;
                case "save" when _ready:
                    if (_pond.ReceiveSave(message) is { } rejected) Send(rejected);
                    break;
            }
        }
        catch (Exception ex) when (ex is System.Text.Json.JsonException or InvalidOperationException or IOException or FormatException or ArgumentException)
        { App.Log($"[MoYu] Widget message rejected: {ex.Message}"); }
    }

    internal void SetVisible(bool visible) { _visible = visible; ApplyVisibility(); }
    private void ApplyVisibility() { if (!_disposed) _pond.SetSurface(_id, _visible && IsLoaded); }
    private void StateChanged() => DispatcherQueue.TryEnqueue(() =>
    {
        var message = _pond.Message();
        long sequence = message["sequence"]!.GetValue<long>();
        if (!_ready || _lastSequence == sequence) return;
        _lastSequence = sequence;
        Send(message);
    });
    private void VisibilityChanged() => DispatcherQueue.TryEnqueue(() => Send(new JsonObject
    {
        ["type"] = "visibility", ["paused"] = !_visible || !IsLoaded || _pond.IsLocked,
        ["audio"] = _pond.MayPlayAudio(_id)
    }));
    private void Send(JsonObject message)
    {
        if (_ready && !_disposed) _ = SendAsync(message);
    }
    private async Task SendAsync(JsonObject message)
    {
        try { await _web.ExecuteScriptAsync($"window.__boxReceive?.({message.ToJsonString()});"); }
        catch (Exception ex) { if (!_disposed) App.Log($"[MoYu] Widget update failed: {ex.Message}"); }
    }
    private void Fail(string message)
    {
        if (_disposed) return;
        _error.Text = $"MoYu 无法启动。{message}";
        _error.Visibility = Visibility.Visible;
        App.Log($"[MoYu] {message}");
    }
    internal void Reload() { if (!_disposed) _web.CoreWebView2?.Reload(); }
    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _pond.Changed -= StateChanged;
        _pond.VisibilityChanged -= VisibilityChanged;
        _pond.RemoveSurface(_id);
        _web.Close();
    }
}
