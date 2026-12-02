using DeskBox.Models;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class WidgetRegistryTests
{
    [Fact]
    public void SavedEnabledPondOnlyRestoresWhileGrayTestAccessIsGranted()
    {
        bool allowed = false;
        var registry = new WidgetRegistry([new(WidgetKind.MoYu, true, true)], isMoYuAvailable: () => allowed);
        var settings = new AppSettings();
        var widget = new WidgetConfig { WidgetKind = WidgetKind.MoYu };
        FeatureWidgetSettings.SetEnabled(settings, WidgetKind.MoYu, true);
        Assert.False(registry.IsAvailableForSession(widget, settings));
        allowed = true;
        Assert.True(registry.IsAvailableForSession(widget, settings));
        allowed = false;
        Assert.False(registry.IsAvailableForSession(widget, settings));
        Assert.True(FeatureWidgetSettings.IsEnabled(settings, WidgetKind.MoYu));
    }

    [Fact]
    public void SevenPaws_EnableStateSurvivesSettingsRoundTripAndGatesWindowRestore()
    {
        var settings = new AppSettings();
        var widget = new WidgetConfig { WidgetKind = WidgetKind.SevenPaws };
        Assert.False(WidgetRegistry.Default.IsAvailableForSession(widget, settings));

        FeatureWidgetSettings.SetEnabled(settings, WidgetKind.SevenPaws, true);
        string json = System.Text.Json.JsonSerializer.Serialize(settings);
        var restored = System.Text.Json.JsonSerializer.Deserialize<AppSettings>(json)!;

        FeatureWidgetSettings.Normalize(restored);
        Assert.True(WidgetRegistry.Default.IsAvailableForSession(widget, restored));
        Assert.False(TestServices.CreateWidgetContentFactory().CanCreateDetachedContent(WidgetKind.SevenPaws));
    }

    [Fact]
    public void Default_KnowsFutureWidgetKindsAndCreatesImplementedWindows()
    {
        var registry = WidgetRegistry.Default;

        Assert.True(registry.IsKnown(WidgetKind.Weather));
        Assert.True(registry.CanCreateWindow(WidgetKind.Weather));
        Assert.True(registry.CanCreateWindow(WidgetKind.File));
        Assert.True(registry.CanCreateWindow(WidgetKind.QuickCapture));
        Assert.True(registry.CanCreateWindow(WidgetKind.Todo));
        Assert.True(registry.CanCreateWindow(WidgetKind.Music));
    }

    [Fact]
    public void IsAvailableForSession_RespectsQuickCaptureEnabledSetting()
    {
        var registry = WidgetRegistry.Default;
        var quickCaptureWidget = new WidgetConfig
        {
            WidgetKind = WidgetKind.QuickCapture
        };

        Assert.False(registry.IsAvailableForSession(
            quickCaptureWidget,
            new AppSettings { QuickCaptureEnabled = false }));
        Assert.True(registry.IsAvailableForSession(
            quickCaptureWidget,
            new AppSettings { QuickCaptureEnabled = true }));
    }

    [Fact]
    public void IsAvailableForSession_UsesFeatureWidgetStateOverLegacyQuickCaptureSetting()
    {
        var registry = WidgetRegistry.Default;
        var quickCaptureWidget = new WidgetConfig
        {
            WidgetKind = WidgetKind.QuickCapture
        };
        var settings = new AppSettings { QuickCaptureEnabled = true };
        FeatureWidgetSettings.SetEnabled(settings, WidgetKind.QuickCapture, false);

        Assert.False(registry.IsAvailableForSession(quickCaptureWidget, settings));
    }

    [Fact]
    public void IsAvailableForSession_RejectsFutureKindsUntilImplemented()
    {
        var registry = WidgetRegistry.Default;
        var tagsWidget = new WidgetConfig
        {
            WidgetKind = WidgetKind.Tags
        };

        Assert.False(registry.IsAvailableForSession(tagsWidget, new AppSettings()));
    }

    [Fact]
    public void IsAvailableForSession_RespectsTodoEnabledSetting()
    {
        var registry = WidgetRegistry.Default;
        var todoWidget = new WidgetConfig
        {
            WidgetKind = WidgetKind.Todo
        };

        Assert.False(registry.IsAvailableForSession(
            todoWidget,
            new AppSettings { TodoEnabled = false }));
        Assert.True(registry.IsAvailableForSession(
            todoWidget,
            new AppSettings { TodoEnabled = true }));
    }

    [Fact]
    public void IsAvailableForSession_UsesFeatureWidgetStateOverLegacyTodoSetting()
    {
        var registry = WidgetRegistry.Default;
        var todoWidget = new WidgetConfig
        {
            WidgetKind = WidgetKind.Todo
        };
        var settings = new AppSettings { TodoEnabled = true };
        FeatureWidgetSettings.SetEnabled(settings, WidgetKind.Todo, false);

        Assert.False(registry.IsAvailableForSession(todoWidget, settings));
    }

    [Fact]
    public void IsAvailableForSession_RespectsMusicFeatureWidgetState()
    {
        var registry = WidgetRegistry.Default;
        var musicWidget = new WidgetConfig
        {
            WidgetKind = WidgetKind.Music
        };
        var settings = new AppSettings();

        Assert.False(registry.IsAvailableForSession(musicWidget, settings));

        FeatureWidgetSettings.SetEnabled(settings, WidgetKind.Music, true);

        Assert.True(registry.IsAvailableForSession(musicWidget, settings));
    }
}
