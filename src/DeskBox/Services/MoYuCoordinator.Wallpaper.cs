using DeskBox.Core.Persistence;
using System.Diagnostics;
using System.IO.Pipes;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace DeskBox.Services;

internal sealed partial class MoYuCoordinator
{
    private const string WallpaperSurface = "wallpaper";
    private readonly SemaphoreSlim _wallpaperGate = new(1);
    private WallpaperSession? _wallpaper;
    private bool _wallpaperPaused;
    internal bool WallpaperEnabled
    {
        get
        {
            lock (_gate)
                return LocalSettings["wallpaperEnabled"] is not JsonValue value ||
                    !value.TryGetValue<bool>(out bool enabled) || enabled;
        }
    }

    internal async Task SetWallpaperAsync(bool enabled)
    {
        bool previous;
        lock (_gate)
        {
            if (enabled && !IsAvailable) throw new InvalidOperationException("锦鲤池塘仅向灰度测试用户开放。");
            if (enabled && !_active) throw new InvalidOperationException("请先启用 MoYu 锦鲤池塘。");
            previous = WallpaperEnabled;
            WriteLocalSetting("wallpaperEnabled", enabled);
            if (!enabled) _wallpaperPaused = false;
        }
        try { await ApplyWallpaperAsync(); }
        catch
        {
            lock (_gate) WriteLocalSetting("wallpaperEnabled", previous);
            throw;
        }
        finally { Changed?.Invoke(); }
    }

    internal async Task ToggleWallpaperPauseAsync()
    {
        lock (_gate) _wallpaperPaused = !_wallpaperPaused;
        await SendWallpaperAsync(WallpaperVisibility());
    }

    internal async Task ReloadWallpaperAsync()
    {
        await ApplyWallpaperAsync();
        await SendWallpaperAsync(new JsonObject { ["type"] = "reload" });
    }

    internal Task OpenWallpaperPanelAsync() =>
        SendWallpaperAsync(new JsonObject { ["type"] = "open-panel", ["panel"] = "settings" });

    internal async Task ApplyWallpaperAsync()
    {
        WallpaperSession session;
        await _wallpaperGate.WaitAsync();
        try
        {
            bool start;
            lock (_gate) start = IsAvailable && _active && !_disposed && WallpaperEnabled;
            if (start && _wallpaper is { } running && !running.Process.HasExited && !running.Work.IsCompleted)
                session = running;
            else
            {
                if (_wallpaper is { } previous) await StopWallpaperAsync(previous);
                if (!start) return;
                session = StartWallpaper();
            }
        }
        finally { _wallpaperGate.Release(); }

        string? error;
        try { error = await session.Startup.Task.WaitAsync(TimeSpan.FromSeconds(25)); }
        catch (TimeoutException) { error = "MoYu 壁纸组件启动超时。"; }
        if (error is null) return;

        await _wallpaperGate.WaitAsync();
        try
        {
            if (_wallpaper == session) await StopWallpaperAsync(session);
        }
        finally { _wallpaperGate.Release(); }
        throw new InvalidOperationException(error);
    }

    private WallpaperSession StartWallpaper()
    {
        string executable = Path.Combine(AppContext.BaseDirectory, "MoYuHost", "DeskBox.MoYuHost.exe");
        if (!File.Exists(executable)) throw new FileNotFoundException("MoYu 壁纸组件未正确安装。", executable);
        string name = "DeskBox.MoYu." + Guid.NewGuid().ToString("N");
        var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        try
        {
            var info = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = true };
            info.ArgumentList.Add(name);
            info.ArgumentList.Add(Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture));
            info.ArgumentList.Add(_root);
            var process = Process.Start(info) ?? throw new InvalidOperationException("无法启动 MoYu 壁纸组件。");
            var session = new WallpaperSession(process, server);
            _wallpaper = session;
            session.Work = RunWallpaperAsync(session);
            return session;
        }
        catch { server.Dispose(); throw; }
    }

    private sealed class WallpaperSession(Process process, NamedPipeServerStream server)
    {
        internal readonly Process Process = process;
        internal readonly NamedPipeServerStream Server = server;
        internal readonly MoYuPipe Pipe = new(server);
        internal readonly CancellationTokenSource Lifetime = new();
        internal readonly TaskCompletionSource<string?> Startup = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal volatile bool Bootstrapped;
        internal Task Work = Task.CompletedTask;
    }

    private JsonObject WallpaperVisibility()
    {
        lock (_gate) return new JsonObject { ["type"] = "visibility", ["paused"] = _wallpaperPaused || _locked,
            ["audio"] = !_wallpaperPaused && MayPlayAudio(WallpaperSurface) };
    }

    private void WallpaperStateChanged() => _ = SendWallpaperAsync(Message());
    private void WallpaperVisibilityChanged() => _ = SendWallpaperAsync(WallpaperVisibility());

    private async Task SendWallpaperAsync(JsonObject message)
    {
        WallpaperSession? session = _wallpaper;
        if (session is null || !session.Bootstrapped || !session.Server.IsConnected) return;
        try { await session.Pipe.SendAsync(message.ToJsonString(), session.Lifetime.Token); }
        catch (Exception ex) when (ex is IOException or InvalidOperationException or OperationCanceledException)
        { App.Log($"[MoYu] Wallpaper command deferred: {ex.GetType().Name}"); }
    }

    private async Task RunWallpaperAsync(WallpaperSession session)
    {
        CancellationToken token = session.Lifetime.Token;
        try
        {
            using var connect = CancellationTokenSource.CreateLinkedTokenSource(token);
            connect.CancelAfter(TimeSpan.FromSeconds(15));
            var connected = session.Server.WaitForConnectionAsync(connect.Token);
            var exited = session.Process.WaitForExitAsync(connect.Token);
            if (await Task.WhenAny(connected, exited) == exited && !connected.IsCompleted)
                connect.Cancel();
            await connected;
            connect.Cancel();
            await session.Pipe.SendAsync(Message().ToJsonString(), token);
            session.Bootstrapped = true;
            await session.Pipe.SendAsync(Message().ToJsonString(), token);
            await session.Pipe.SendAsync(WallpaperVisibility().ToJsonString(), token);
            while (!token.IsCancellationRequested)
            {
                string json = await session.Pipe.ReceiveAsync(token);
                try
                {
                    var message = JsonNode.Parse(json)?.AsObject();
                    switch (message?["type"]?.GetValue<string>())
                    {
                        case "visible": SetSurface(WallpaperSurface, message["visible"]!.GetValue<bool>()); break;
                        case "ready": await session.Pipe.SendAsync(Message().ToJsonString(), token); break;
                        case "wallpaper-started": session.Startup.TrySetResult(null); break;
                        case "wallpaper-error":
                            string error = message["message"]?.GetValue<string>() ?? "MoYu 壁纸组件启动失败。";
                            session.Startup.TrySetResult(error);
                            App.Log($"[MoYu] Wallpaper error: {error}");
                            break;
                        case "save":
                            if (ReceiveSave(message) is { } rejected)
                                await session.Pipe.SendAsync(rejected.ToJsonString(), token);
                            break;
                    }
                }
                catch (Exception ex) when (ex is JsonException or FormatException or ArgumentException or InvalidOperationException or InvalidDataException or NullReferenceException)
                { App.Log($"[MoYu] Wallpaper message rejected: {ex.GetType().Name}"); }
            }
        }
        catch (Exception ex) when (ex is IOException or InvalidOperationException or OperationCanceledException)
        { if (!token.IsCancellationRequested) App.Log($"[MoYu] Wallpaper disconnected: {ex.GetType().Name}"); }
        finally
        {
            session.Startup.TrySetResult("MoYu 壁纸组件在就绪前已退出或断开。");
            session.Bootstrapped = false;
            RemoveSurface(WallpaperSurface);
            session.Server.Dispose();
        }
    }

    private async Task StopWallpaperAsync(WallpaperSession session)
    {
        session.Startup.TrySetResult(null);
        try
        {
            using var quit = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            if (session.Server.IsConnected) await session.Pipe.SendAsync("{\"type\":\"quit\"}", quit.Token);
            if (!session.Process.HasExited) await session.Process.WaitForExitAsync(quit.Token);
        }
        catch (Exception ex) when (ex is IOException or InvalidOperationException or OperationCanceledException)
        {
            if (!session.Process.HasExited) session.Process.Kill();
        }
        finally
        {
            session.Lifetime.Cancel();
            await session.Work;
            _wallpaper = null;
            session.Lifetime.Dispose();
            session.Process.Dispose();
        }
    }
}
