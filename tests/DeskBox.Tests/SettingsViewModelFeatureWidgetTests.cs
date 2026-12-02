using DeskBox.Models;
using DeskBox.Services;
namespace DeskBox.Tests;

public sealed class FeatureWidgetEntryFactoryTests
{
    [Fact]
    public void CreateEntries_OnlyIncludesAvailableImplementedKinds()
    {
        var settingsService = new SettingsService();
        var localizationService = TestServices.CreateLocalizationService();
        var factory = new FeatureWidgetEntryFactory(
            localizationService,
            TestServices.CreateWidgetContentFactory(),
            WidgetRegistry.Default,
            kind => FeatureWidgetSettings.IsEnabled(settingsService.Settings, kind));

        var entries = factory.CreateEntries();

        Assert.Equal(
        [
            WidgetKind.QuickCapture,
            WidgetKind.Todo,
            WidgetKind.Music,
            WidgetKind.Weather,
            WidgetKind.SystemMonitor,
            WidgetKind.Search,
            WidgetKind.Glance,
            WidgetKind.Tree,
            WidgetKind.DingTalkGroupDocs,
            WidgetKind.Calendar,
            WidgetKind.SevenPaws
        ], entries.Select(entry => entry.Kind));
        Assert.All(entries, entry =>
        {
            Assert.True(entry.ShowToggle);
            Assert.True(entry.CanToggle);
            Assert.True(entry.IsAvailable);
        });
        Assert.DoesNotContain(entries, entry =>
            entry.Kind is WidgetKind.Tags or WidgetKind.MoYu);
        Assert.Equal("DingTalk widget", Assert.Single(entries,
            entry => entry.Kind == WidgetKind.DingTalkGroupDocs).Title);
    }

    [Fact]
    public void PondEntryFollowsGrayTestAccessWithoutChangingOtherFeatures()
    {
        bool allowed = false;
        var registry = new WidgetRegistry([
            new(WidgetKind.MoYu, true, true),
            new(WidgetKind.Tree, true, true)
        ], isMoYuAvailable: () => allowed);
        var factory = new FeatureWidgetEntryFactory(TestServices.CreateLocalizationService(),
            TestServices.CreateWidgetContentFactory(), registry, _ => false);
        WidgetKind[] initial = factory.CreateEntries().Select(entry => entry.Kind).ToArray();
        Assert.DoesNotContain(WidgetKind.MoYu, initial);
        allowed = true;
        Assert.Contains(factory.CreateEntries(), entry => entry.Kind == WidgetKind.MoYu && entry.CanToggle);
        allowed = false;
        Assert.Equal(initial, factory.CreateEntries().Select(entry => entry.Kind));
    }
}
