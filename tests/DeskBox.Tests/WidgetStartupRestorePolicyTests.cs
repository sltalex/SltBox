using DeskBox.Models;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class WidgetStartupRestorePolicyTests
{
    [Fact]
    public void CloseMoYuGrids_PreventsStartupRestorationAndKeepsTheFeatureEnabled()
    {
        var pond = new WidgetConfig { Id = "pond", WidgetKind = WidgetKind.MoYu, IsVisible = true };
        var todo = new WidgetConfig { Id = "todo", WidgetKind = WidgetKind.Todo, IsVisible = true };
        var settings = new AppSettings { Widgets = [pond, todo] };
        FeatureWidgetSettings.SetEnabled(settings, WidgetKind.MoYu, true);

        Assert.True(WidgetStartupRestorePolicy.CloseMoYuGrids(settings, _ => false));
        Assert.True(pond.IsDisabled);
        Assert.False(pond.IsVisible);
        Assert.True(FeatureWidgetSettings.IsEnabled(settings, WidgetKind.MoYu));
        Assert.Same(todo, Assert.Single(WidgetStartupRestorePolicy.SelectEnabledWidgets(settings, _ => false)));
        Assert.False(WidgetStartupRestorePolicy.CloseMoYuGrids(settings, _ => false));
    }

    [Fact]
    public void SelectEnabledWidgets_IncludesPreviouslyHiddenWidgets()
    {
        var hidden = new WidgetConfig
        {
            Id = "hidden",
            IsVisible = false
        };
        var disabled = new WidgetConfig
        {
            Id = "disabled",
            IsVisible = false,
            IsDisabled = true
        };
        var deleted = new WidgetConfig
        {
            Id = "deleted",
            IsVisible = false
        };
        var settings = new AppSettings
        {
            Widgets = [hidden, disabled, deleted]
        };

        IReadOnlyList<WidgetConfig> selected =
            WidgetStartupRestorePolicy.SelectEnabledWidgets(
                settings,
                id => string.Equals(id, deleted.Id, StringComparison.Ordinal));

        Assert.Equal(hidden.Id, Assert.Single(selected).Id);
    }

    [Fact]
    public void SelectEnabledWidgets_RestoresOnlyTheActiveGroupSurface()
    {
        var first = new WidgetConfig { Id = "first", IsVisible = false };
        var second = new WidgetConfig { Id = "second", IsVisible = false };
        var settings = new AppSettings
        {
            Widgets = [first, second],
            WidgetGroups =
            [
                new WidgetGroupConfig
                {
                    Id = "group",
                    SurfaceId = "surface",
                    MemberIds = [first.Id, second.Id],
                    ActiveMemberId = second.Id,
                    IsVisible = false
                }
            ]
        };

        IReadOnlyList<WidgetConfig> selected =
            WidgetStartupRestorePolicy.SelectEnabledWidgets(settings, _ => false);

        Assert.Equal(second.Id, Assert.Single(selected).Id);
    }

    [Fact]
    public void GetStartupHideReason_HidesOnlyForQuickRevealOrSilentStartup()
    {
        Assert.Equal(
            "quick-reveal-layer",
            WidgetStartupRestorePolicy.GetStartupHideReason(
                usesQuickRevealLayer: true,
                settings: new AppSettings { }));
        Assert.Equal(
            "silent-startup",
            WidgetStartupRestorePolicy.GetStartupHideReason(
                usesQuickRevealLayer: false,
                settings: new AppSettings { SilentStartup = true }));
        // Quick reveal keeps its dedicated reason even when the silent-startup
        // preference is also on: the log must name the layer, not the setting.
        Assert.Equal(
            "quick-reveal-layer",
            WidgetStartupRestorePolicy.GetStartupHideReason(
                usesQuickRevealLayer: true,
                settings: new AppSettings { SilentStartup = true }));
        Assert.Null(WidgetStartupRestorePolicy.GetStartupHideReason(
            usesQuickRevealLayer: false,
            settings: new AppSettings { }));
    }

    [Fact]
    public void GetStartupHideReason_RejectsNullSettings()
    {
        Assert.Throws<ArgumentNullException>(
            () => WidgetStartupRestorePolicy.GetStartupHideReason(false, null!));
    }

    [Fact]
    public void MarkVisible_SynchronizesTheWholeGroupAndStandaloneWidget()
    {
        var first = new WidgetConfig { Id = "first", IsVisible = false };
        var second = new WidgetConfig { Id = "second", IsVisible = false };
        var standalone = new WidgetConfig { Id = "standalone", IsVisible = false };
        var group = new WidgetGroupConfig
        {
            Id = "group",
            SurfaceId = "surface",
            MemberIds = [first.Id, second.Id],
            ActiveMemberId = first.Id,
            IsVisible = false
        };
        var settings = new AppSettings
        {
            Widgets = [first, second, standalone],
            WidgetGroups = [group]
        };

        bool changed = WidgetStartupRestorePolicy.MarkVisible(
            settings,
            [first, standalone]);

        Assert.True(changed);
        Assert.True(group.IsVisible);
        Assert.True(first.IsVisible);
        Assert.True(second.IsVisible);
        Assert.True(standalone.IsVisible);
        Assert.False(WidgetStartupRestorePolicy.MarkVisible(
            settings,
            [first, standalone]));
    }
}
