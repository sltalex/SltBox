using System.Text;
using DeskBox.Platform;
using DeskBox.Views;
using Microsoft.UI.Dispatching;
using Windows.Graphics;

namespace DeskBox.Services;

internal sealed class AquariumDesktopService : IDisposable
{
    private readonly AquariumService _aquarium;
    private readonly SettingsService _settings;
    private readonly SevenPawsDesktopService _cat;
    private readonly LocalizationService _strings;
    private readonly DispatcherQueue _queue;
    private readonly DispatcherQueueTimer _timer;
    private AquariumDesktopWindow? _window;
    private string? _account;
    private nint _pet;
    private bool _disposed;

    internal AquariumDesktopService(AquariumService aquarium, SettingsService settings,
        SevenPawsDesktopService cat, LocalizationService strings, DispatcherQueue queue)
    {
        _aquarium = aquarium;
        _settings = settings;
        _cat = cat;
        _strings = strings;
        _queue = queue;
        _timer = queue.CreateTimer();
        _timer.Interval = TimeSpan.FromMilliseconds(200);
        _timer.Tick += (_, _) => Reconcile();
        _aquarium.Changed += Changed;
    }

    internal void Show()
    {
        if (_disposed || !_aquarium.IsAvailable) return;
        if (_window is null)
        {
            _account = _aquarium.CurrentUserId;
            _window = new AquariumDesktopWindow(_aquarium, _settings, _strings);
            _window.Closed += OnClosed;
            Reconcile();
            _window?.Show();
            _timer.Start();
            return;
        }
        else _window.Activate();
        Reconcile();
    }

    private void Changed() => _queue.TryEnqueue(Reconcile);

    internal void Reconcile()
    {
        if (_disposed || _window is not { } window) return;
        if (!_aquarium.IsAvailable || _aquarium.CurrentUserId != _account)
        {
            window.Dispose();
            return;
        }
        try
        {
            RectInt32? cat = null;
            if (_settings.Settings.WidgetLayout.AquariumDockToCat && _cat.DesktopProcessId is uint pid)
            {
                if (!IsPet(_pet, pid))
                {
                    _pet = 0;
                    Win32Helper.EnumWindows((handle, _) =>
                    {
                        if (!IsPet(handle, pid)) return true;
                        var title = new StringBuilder(24);
                        Win32Helper.GetWindowText(handle, title, title.Capacity);
                        if (title.ToString() != "喵咪") return true;
                        _pet = handle;
                        return false;
                    }, 0);
                }
                if (_pet != 0 && Win32Helper.GetWindowRect(_pet, out var r))
                    cat = new(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
            }
            window.Place(cat);
        }
        catch (Exception error)
        {
            App.Log($"[Aquarium] Desktop placement failed: {error.Message}");
        }
    }

    private static bool IsPet(nint handle, uint pid)
    {
        if (handle == 0 || !Win32Helper.IsWindowVisible(handle) || Win32Helper.IsIconic(handle)) return false;
        Win32Helper.GetWindowThreadProcessId(handle, out uint owner);
        return owner == pid;
    }

    private void OnClosed()
    {
        _timer.Stop();
        _window = null;
        _account = null;
        _pet = 0;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _aquarium.Changed -= Changed;
        _timer.Stop();
        _window?.Dispose();
    }
}
