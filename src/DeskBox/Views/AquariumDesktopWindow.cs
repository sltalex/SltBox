using DeskBox.Controls.WidgetContents;
using DeskBox.Helpers;
using DeskBox.Platform;
using DeskBox.Services;
using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.Graphics;
using Windows.System;
using Windows.UI.Core;
using WinRT.Interop;

namespace DeskBox.Views;

internal sealed class AquariumDesktopWindow : IDisposable
{
    private readonly Window _window = new();
    private readonly AppWindow _appWindow;
    private readonly AquariumWidgetContent _content;
    private readonly Grid _root = new();
    private readonly Grid _toolbar = new() { VerticalAlignment = VerticalAlignment.Top, Background = new SolidColorBrush(ColorHelper.FromArgb(225, 10, 40, 55)) };
    private readonly SettingsService _settings;
    private readonly LocalizationService _strings;
    private readonly nint _handle;
    private bool _over;
    private bool _disposed;
    private bool _placing;
    private bool _docked;
    private bool _firstPlace = true;
    private bool _wasExposed = true;
    private PointInt32? _dragOrigin;
    private PointInt32 _windowOrigin;

    internal event Action? Closed;
    private Models.WidgetLayoutSettingsSlice Preferences => _settings.Settings.WidgetLayout;

    internal AquariumDesktopWindow(AquariumService service, SettingsService settings, LocalizationService strings)
    {
        _settings = settings;
        _strings = strings;
        _content = new AquariumWidgetContent(service, () => Preferences.AquariumAnimationsEnabled);
        _window.Title = strings.T("Aquarium.Title");
        _root.Background = new SolidColorBrush(ColorHelper.FromArgb(255, 9, 38, 50));
        _root.Children.Add(_content);
        _root.Children.Add(_toolbar);
        _window.Content = _root;
        _handle = WindowNative.GetWindowHandle(_window);
        _appWindow = AppWindow.GetFromWindowId(Win32Interop.GetWindowIdFromWindow(_handle));
        WindowShellState.TryHideFromSwitchers(_appWindow);
        if (_appWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.SetBorderAndTitleBar(true, false);
            presenter.IsResizable = true;
            presenter.IsMaximizable = false;
            presenter.IsMinimizable = false;
            presenter.IsAlwaysOnTop = Preferences.AquariumAlwaysOnTop;
        }
        _window.Closed += (_, _) => Cleanup();
        _appWindow.Changed += OnWindowChanged;

        var title = new TextBlock
        {
            Text = _window.Title, Margin = new Thickness(12, 0, 4, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Foreground = new SolidColorBrush(Colors.White), FontSize = 12
        };
        _toolbar.Children.Add(title);
        var actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Spacing = 4, Margin = new Thickness(0, 2, 4, 2) };
        _toolbar.Children.Add(actions);
        var menu = new Button { Content = "⋯", MinWidth = 36 };
        ToolTipService.SetToolTip(menu, strings.T("Aquarium.Desktop.Controls"));
        menu.Click += (_, _) => Options().ShowAt(menu);
        var close = new Button { Content = "×", MinWidth = 36 };
        ToolTipService.SetToolTip(close, strings.T("Aquarium.Desktop.Close"));
        close.Click += (_, _) => Dispose();
        actions.Children.Add(menu);
        actions.Children.Add(close);

        _root.PointerEntered += (_, _) => { _over = true; UpdateToolbar(); };
        _root.PointerExited += (_, _) => { _over = false; UpdateToolbar(); };
        _root.RightTapped += (_, e) => { Options().ShowAt(_root, e.GetPosition(_root)); e.Handled = true; };
        _toolbar.PointerPressed += (_, e) => BeginDrag(e);
        _root.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((_, e) =>
        {
            if (Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Menu).HasFlag(CoreVirtualKeyStates.Down))
                BeginDrag(e);
        }), true);
        _root.PointerMoved += (_, e) =>
        {
            if (_dragOrigin is not { } origin || !Win32Helper.GetCursorPos(out var cursor)) return;
            _appWindow.Move(new(_windowOrigin.X + cursor.X - origin.X, _windowOrigin.Y + cursor.Y - origin.Y));
            e.Handled = true;
        };
        _root.PointerReleased += (_, _) => EndDrag();
        _root.PointerCanceled += (_, _) => EndDrag();
        _root.PointerCaptureLost += (_, _) => EndDrag();
        UpdateToolbar();
    }

    private void BeginDrag(PointerRoutedEventArgs args)
    {
        if (_dragOrigin is not null || !args.GetCurrentPoint(_root).Properties.IsLeftButtonPressed ||
            !Win32Helper.GetCursorPos(out var cursor)) return;
        if (!_root.CapturePointer(args.Pointer)) return;
        _dragOrigin = new(cursor.X, cursor.Y);
        _windowOrigin = _appWindow.Position;
        Preferences.AquariumDockToCat = _docked = false;
        args.Handled = true;
    }

    private void EndDrag()
    {
        if (_dragOrigin is null) return;
        _dragOrigin = null;
        _root.ReleasePointerCaptures();
        RememberBounds(true);
        UpdateToolbar();
    }

    private void UpdateToolbar() => _toolbar.Visibility =
        Preferences.AquariumControls == AquariumControls.Always ||
        Preferences.AquariumControls == AquariumControls.Hover && (_over || _dragOrigin is not null)
            ? Visibility.Visible : Visibility.Collapsed;

    private MenuFlyout Options()
    {
        var menu = new MenuFlyout();
        void Add(string key, Action action, bool? selected = null)
        {
            MenuFlyoutItem item = selected is bool check ? new ToggleMenuFlyoutItem { IsChecked = check } : new MenuFlyoutItem();
            item.Text = _strings.T("Aquarium.Desktop." + key);
            item.Click += (_, _) => action();
            menu.Items.Add(item);
        }
        void Save() => _settings.SaveDebounced();
        Add("Dock", () =>
        {
            Preferences.AquariumDockToCat = !Preferences.AquariumDockToCat;
            if (!Preferences.AquariumDockToCat) { _docked = false; RememberBounds(true); }
            Save();
        }, Preferences.AquariumDockToCat);
        Add("Top", () =>
        {
            Preferences.AquariumAlwaysOnTop = !Preferences.AquariumAlwaysOnTop;
            if (_appWindow.Presenter is OverlappedPresenter p) p.IsAlwaysOnTop = Preferences.AquariumAlwaysOnTop;
            Save();
        }, Preferences.AquariumAlwaysOnTop);
        Add("Names", () =>
        {
            Preferences.AquariumShowNames = !Preferences.AquariumShowNames;
            _content.RefreshDisplayPreferences();
            Save();
        }, Preferences.AquariumShowNames);
        var lighting = new MenuFlyoutSubItem { Text = _strings.T("Aquarium.Desktop.Light") };
        foreach (AquariumLight light in Enum.GetValues<AquariumLight>())
        {
            var option = new RadioMenuFlyoutItem { Text = _strings.T("Aquarium.Desktop." + light), GroupName = "AquariumLight", IsChecked = light == Preferences.AquariumLight };
            option.Click += (_, _) =>
            {
                Preferences.AquariumLight = light;
                _content.RefreshDisplayPreferences();
                Save();
            };
            lighting.Items.Add(option);
        }
        menu.Items.Add(lighting);
        Add("Orbit", () => _content.SetAutoOrbit(!_content.AutoOrbit), _content.AutoOrbit);
        Add("Reset", _content.ResetCamera);
        var controls = new MenuFlyoutSubItem { Text = _strings.T("Aquarium.Desktop.Controls") };
        foreach (AquariumControls mode in Enum.GetValues<AquariumControls>())
        {
            var option = new RadioMenuFlyoutItem { Text = _strings.T("Aquarium.Desktop." + mode), GroupName = "AquariumControls", IsChecked = mode == Preferences.AquariumControls };
            option.Click += (_, _) => { Preferences.AquariumControls = mode; UpdateToolbar(); Save(); };
            controls.Items.Add(option);
        }
        menu.Items.Add(controls);
        Add("Close", Dispose);
        return menu;
    }

    internal void Show() => _appWindow.Show(activateWindow: false);
    internal void Activate() => _window.Activate();

    internal void Place(RectInt32? pet)
    {
        if (_disposed || _dragOrigin is not null) return;
        var display = pet is RectInt32 rect
            ? DisplayArea.GetFromRect(rect, DisplayAreaFallback.Nearest)
            : _firstPlace && Preferences.AquariumWindowX is int x && Preferences.AquariumWindowY is int y
                ? DisplayArea.GetFromPoint(new(x, y), DisplayAreaFallback.Nearest)
                : DisplayArea.GetFromWindowId(_appWindow.Id, DisplayAreaFallback.Nearest);
        RectInt32 work = display.WorkArea;
        double dpi = Win32Helper.GetDpiScaleForPoint(work.X + work.Width / 2, work.Y + work.Height / 2);
        SizeInt32 current = _appWindow.Size;
        SizeInt32 size = _firstPlace
            ? new(Preferences.AquariumWindowWidth > 0 ? Preferences.AquariumWindowWidth : (int)(465 * dpi),
                Preferences.AquariumWindowHeight > 0 ? Preferences.AquariumWindowHeight : (int)(330 * dpi))
            : current;
        size.Width = Math.Clamp(size.Width, Math.Min(work.Width, (int)(245 * dpi)), work.Width);
        size.Height = Math.Clamp(size.Height, Math.Min(work.Height, (int)(175 * dpi)), work.Height);
        PointInt32 position = _appWindow.Position;
        PointInt32 preferred = _firstPlace
            ? new(Preferences.AquariumWindowX ?? work.X + work.Width - size.Width - 24,
                Preferences.AquariumWindowY ?? work.Y + work.Height - size.Height - 24)
            : position;
        _docked = pet.HasValue;
        PointInt32 point = AquariumDisplay.Place(work, size, pet, preferred, -(int)(8 * dpi));
        _firstPlace = false;
        if (point.X != position.X || point.Y != position.Y || size.Width != current.Width || size.Height != current.Height)
        {
            _placing = true;
            try { _appWindow.MoveAndResize(new(point.X, point.Y, size.Width, size.Height)); }
            finally { _placing = false; }
        }
        bool exposed = Win32Helper.IsWindowVisible(_handle) && !Win32Helper.IsIconic(_handle);
        if (_wasExposed != exposed) { _wasExposed = exposed; _content.SetVisible(exposed); }
    }

    private void OnWindowChanged(AppWindow sender, AppWindowChangedEventArgs args)
    {
        if (!_firstPlace && !_placing && _dragOrigin is null && (args.DidSizeChange || args.DidPositionChange))
            RememberBounds(!_docked);
    }

    private void RememberBounds(bool position)
    {
        SizeInt32 size = _appWindow.Size;
        Preferences.AquariumWindowWidth = size.Width;
        Preferences.AquariumWindowHeight = size.Height;
        if (position)
        {
            Preferences.AquariumWindowX = _appWindow.Position.X;
            Preferences.AquariumWindowY = _appWindow.Position.Y;
        }
        _settings.SaveDebounced();
    }

    private void Cleanup()
    {
        if (_disposed) return;
        _disposed = true;
        _appWindow.Changed -= OnWindowChanged;
        _content.Dispose();
        Closed?.Invoke();
    }

    public void Dispose()
    {
        if (_disposed) return;
        Cleanup();
        _window.Close();
    }
}
