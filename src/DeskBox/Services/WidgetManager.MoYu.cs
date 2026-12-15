using DeskBox.Models;
using DeskBox.Platform;
using Microsoft.UI.Windowing;
using Windows.Graphics;

namespace DeskBox.Services;

public sealed partial class WidgetManager
{
    private MoYuCoordinator? _moYu;
    private GrayTestAccessService? _moYuAccess;
    private bool _moYuStartupRestoreCompleted;
    internal void ConfigureMoYu(MoYuCoordinator service, GrayTestAccessService access)
    {
        _moYu = service;
        _moYuAccess = access;
        access.Changed += OnMoYuAccessChanged;
    }

    private void OnMoYuAccessChanged()
    {
        _moYu?.SetActive(_moYuAccess?.IsAllowed == true && GetFeatureWidgetEnabledState(WidgetKind.MoYu));
        _ = RefreshMoYuAccessAsync();
    }

    private async Task RefreshMoYuAccessAsync()
    {
        if (!HasUiThreadAccess())
        {
            await RunOnUiThreadAsync(RefreshMoYuAccessAsync);
            return;
        }
        SemaphoreSlim gate = _featureWidgetUpdateLocks[WidgetKind.MoYu];
        await gate.WaitAsync();
        try
        {
            bool allowed = _moYuAccess?.IsAllowed == true;
            if (!allowed)
            {
                var visibleConfigs = _settingsService.Settings.WidgetLayout.Widgets.Where(widget =>
                    widget.WidgetKind == WidgetKind.MoYu && widget.IsVisible).ToArray();
                HideAndCloseFeatureWidgetAsync(WidgetKind.MoYu);
                foreach (var config in visibleConfigs) config.IsVisible = true;
            }
            await ApplyMoYuStateAsync(allowed && GetFeatureWidgetEnabledState(WidgetKind.MoYu));
            if (!allowed || !_moYuStartupRestoreCompleted || !GetFeatureWidgetEnabledState(WidgetKind.MoYu)) return;
            foreach (var config in _settingsService.Settings.WidgetLayout.Widgets.Where(widget =>
                widget.WidgetKind == WidgetKind.MoYu && !widget.IsDisabled && widget.IsVisible && !IsDeleted(widget.Id)).ToArray())
                await ShowWidgetAsync(config.Id, reveal: false, autoRestoreOnReveal: false);
        }
        catch (Exception ex) { App.Log($"[MoYu] Access transition failed: {ex.Message}"); }
        finally { gate.Release(); }
    }

    private static void PlaceMoYuOnCurrentDisplay(WidgetConfig config)
    {
        var display = Win32Helper.GetCursorPos(out var cursor)
            ? DisplayArea.GetFromPoint(new PointInt32(cursor.X, cursor.Y), DisplayAreaFallback.Nearest)
            : DisplayArea.Primary;
        var area = display.WorkArea;
        if (area.Width <= 0 || area.Height <= 0) { config.NeedsInitialPlacement = true; return; }
        double scale = WidgetPositioningService.GetDpiScale(area);
        int width = Math.Min(area.Width, WidgetPositioningService.ToPhysicalPixels(config.Width, scale));
        int height = Math.Min(area.Height, WidgetPositioningService.ToPhysicalPixels(config.Height, scale));
        var bounds = new RectInt32(area.X + (area.Width - width) / 2, area.Y + (area.Height - height) / 2, width, height);
        WidgetPositioningService.UpdateConfigFromPhysicalBounds(config, bounds, area);
        WidgetPositioningService.CaptureAnchor(config, bounds, area);
    }

    private async Task SetMoYuEnabledAsync(bool enabled)
    {
        if (enabled)
        {
            await CommitFeatureWidgetStateAsync(WidgetKind.MoYu, true);
            await _settingsService.SaveAsync();
        }
        else
        {
            await SetContentFeatureWidgetEnabledAsync(WidgetKind.MoYu, false);
        }
        await ApplyMoYuStateAsync(enabled);
    }

    internal async Task OpenMoYuGridAsync()
    {
        SemaphoreSlim gate = _featureWidgetUpdateLocks[WidgetKind.MoYu];
        await gate.WaitAsync();
        try
        {
            await CreateSingletonContentFeatureWidgetAsync(WidgetKind.MoYu);
            await ApplyMoYuStateAsync(true);
        }
        finally { gate.Release(); }
    }

    internal async Task CloseMoYuGridAsync(string widgetId)
    {
        if (FindConfig(widgetId) is not { WidgetKind: WidgetKind.MoYu } config || IsDeleted(widgetId))
            return;

        if (WidgetGroupSettings.FindByMember(_settingsService.Settings, widgetId) is not null &&
            !await RemoveWidgetFromGroupAsync(widgetId, revealStandalone: false))
            return;

        // Persist an explicit window close separately from the feature toggle.
        config.IsDisabled = true;
        config.IsVisible = false;
        if (_contentWidgets.TryGetValue(widgetId, out var window))
            CloseFeatureWidgetInstance(window);
        await _settingsService.SaveAsync();
    }

    private async Task ApplyMoYuStateAsync(bool enabled)
    {
        if (_moYu is not { } pond) return;
        enabled &= _widgetRegistry.IsAllowedForCurrentUser(WidgetKind.MoYu);
        pond.SetActive(enabled);
        try { await pond.ApplyWallpaperAsync(); }
        catch (Exception ex) { App.Log($"[MoYu] Wallpaper startup failed: {ex.Message}"); }
    }

    private async Task CloseDisabledMoYuAsync()
    {
        HideAndCloseFeatureWidgetAsync(WidgetKind.MoYu);
        await ApplyMoYuStateAsync(false);
    }
}
