using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using DeskBox.Core.Persistence;
using Microsoft.Web.WebView2.WinForms;

namespace BichiPond
{
    internal sealed partial class PondApp
    {
        private readonly string pipeName;
        private readonly int parentId;
        private NamedPipeClientStream pipeStream;
        private MoYuPipe pipe;
        private long sequence = -1;
        private bool? sentVisible;
        private bool audioAllowed;
        private WebView2 audioView;
        private string pendingPanel;

        private async Task ConnectToBoxAsync()
        {
            var parent = Process.GetProcessById(parentId);
            _ = WatchParentAsync(parent);
            pipeStream = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
            await pipeStream.ConnectAsync(10000, lifetime.Token);
            pipe = new MoYuPipe(pipeStream);
            using var bootstrap = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
            bootstrap.CancelAfter(TimeSpan.FromSeconds(10));
            Receive(await pipe.ReceiveAsync(bootstrap.Token));
            if (PondPage.Bootstrap == null) throw new InvalidDataException("Missing Box pond bootstrap.");
            _ = ReadBoxAsync();
        }

        private async Task WatchParentAsync(Process parent)
        {
            using (parent)
            {
                try { await parent.WaitForExitAsync(lifetime.Token); if (!quitting) Quit(); }
                catch (OperationCanceledException) { }
            }
        }

        private async Task ReadBoxAsync()
        {
            try { while (!quitting) Receive(await pipe.ReceiveAsync(lifetime.Token)); }
            catch (Exception ex) when (ex is IOException or InvalidDataException or OperationCanceledException
                or InvalidOperationException or System.Text.Json.JsonException or NullReferenceException)
            { if (!quitting) Quit(); }
        }

        private void Receive(string json)
        {
            var message = JsonNode.Parse(json).AsObject();
            switch (message["type"]?.GetValue<string>())
            {
                case "state":
                    long next = message["sequence"].GetValue<long>();
                    if (next < sequence) return;
                    sequence = next;
                    PondPage.Bootstrap = json;
                    string mode = message["local"]?["screenMode"]?.GetValue<string>() ?? "single";
                    if (mode != screenMode && mode is "single" or "multi" or "shared") { screenMode = mode; Rebuild(150); }
                    foreach (var view in Views.ToArray()) SendToView(view, json);
                    break;
                case "rejected-save":
                    foreach (var view in Views.ToArray()) SendToView(view, json);
                    break;
                case "visibility":
                    userPaused = message["paused"].GetValue<bool>();
                    audioAllowed = message["audio"].GetValue<bool>();
                    UpdateVisibility();
                    break;
                case "reload": Rebuild(0); break;
                case "open-panel":
                    string panel = message["panel"]?.GetValue<string>();
                    if (!locked && panel is ("fish" or "turtles" or "weather" or "settings"))
                    {
                        if (env == null) pendingPanel = panel;
                        else ShowPanel(panel);
                    }
                    break;
                case "quit": Quit(); break;
            }
        }

        private void RelaySave(WebView2 view, string json)
        {
            var message = JsonNode.Parse(json)?.AsObject();
            if (message?["type"]?.GetValue<string>() is "load" or "ready")
            {
                if (PondPage.Bootstrap != null) SendToView(view, PondPage.Bootstrap);
                UpdateViewAudio(view, force: true);
            }
            else if (message?["type"]?.GetValue<string>() == "save") _ = SendBoxAsync(json);
        }

        private void PublishWallpaperVisibility()
        {
            var next = userPaused || locked ? null : walls.FirstOrDefault(w => w.Visible && !w.Hidden && !w.DesiredPaused && w.View?.CoreWebView2 != null)?.View;
            if (audioView != next)
            {
                var previous = audioView;
                audioView = next;
                UpdateViewAudio(previous, true);
            }
            UpdateViewAudio(next);
            bool visible = next != null;
            if (sentVisible != visible)
            {
                sentVisible = visible;
                _ = SendBoxAsync(visible ? "{\"type\":\"visible\",\"visible\":true}" : "{\"type\":\"visible\",\"visible\":false}");
            }
        }

        private readonly System.Runtime.CompilerServices.ConditionalWeakTable<WebView2, AudioState> audioStates = new();
        private sealed class AudioState { internal bool? Allowed; }
        private void UpdateViewAudio(WebView2 view, bool force = false)
        {
            if (view == null || view.IsDisposed || view.CoreWebView2 == null) return;
            bool allowed = audioAllowed && view == audioView;
            var state = audioStates.GetOrCreateValue(view);
            if (!force && state.Allowed == allowed) return;
            state.Allowed = allowed;
            _ = view.CoreWebView2.ExecuteScriptAsync($"window.__boxAudioAllowed={allowed.ToString().ToLowerInvariant()};window.pondControl?.audioVisibility?.();");
        }

        private static void SendToView(WebView2 view, string json)
        {
            if (!view.IsDisposed && view.CoreWebView2 != null)
                _ = view.CoreWebView2.ExecuteScriptAsync("window.__boxReceive?.(" + json + ");");
        }

        private async Task SendBoxAsync(string json)
        {
            if (pipe == null || quitting) return;
            try { await pipe.SendAsync(json, lifetime.Token); }
            catch (Exception ex) when (ex is IOException or OperationCanceledException or ObjectDisposedException)
            { if (!quitting) Quit(); }
        }
    }
}
