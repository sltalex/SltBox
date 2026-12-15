using System.Text.Json;
using DeskBox.Core.Persistence;
using DeskBox.Models;
using DeskBox.Services;
using Windows.Graphics;

namespace DeskBox.Tests;

public sealed class AquariumDisplayTests
{
    [Fact]
    public void OldWallpaperFlagDoesNotMapToTheFloatingWindow()
    {
        var read = WidgetLayoutStore.ParseLayoutDocument("""
            {"schemaVersion":1,"layout":{"aquariumWallpaperEnabled":true,"aquariumAnimationsEnabled":false}}
            """);
        Assert.False(read.Layout.AquariumAnimationsEnabled);
        Assert.Equal(AquariumLight.Auto, read.Layout.AquariumLight);
        Assert.DoesNotContain("aquariumWallpaperEnabled", WidgetLayoutStore.SettingsWireKeys);
    }

    [Fact]
    public void FloatingPreferencesSurviveLayoutPersistence()
    {
        var layout = new WidgetLayoutSettingsSlice
        {
            AquariumLight = AquariumLight.Sunset, AquariumControls = AquariumControls.Hidden,
            AquariumDockToCat = false, AquariumWindowX = -480, AquariumWindowWidth = 520
        };
        string json = JsonSerializer.Serialize(new WidgetLayoutDocument { Layout = layout },
            WidgetLayoutJsonContext.Default.WidgetLayoutDocument);
        var restored = new WidgetLayoutSettingsSlice();
        restored.CopyFrom(WidgetLayoutStore.ParseLayoutDocument(json).Layout);
        Assert.Equal(AquariumLight.Sunset, restored.AquariumLight);
        Assert.Equal(AquariumControls.Hidden, restored.AquariumControls);
        Assert.False(restored.AquariumDockToCat);
        Assert.Equal(-480, restored.AquariumWindowX);
        Assert.Equal(520, restored.AquariumWindowWidth);
    }

    [Theory]
    [InlineData(5,59,AquariumLight.DeepSea)]
    [InlineData(6,0,AquariumLight.Daylight)]
    [InlineData(17,0,AquariumLight.Sunset)]
    [InlineData(19,30,AquariumLight.DeepSea)]
    public void AutomaticLightingUsesLocalClock(int hour, int minute, AquariumLight expected)
        => Assert.Equal(expected, AquariumDisplay.ResolveLight(AquariumLight.Auto, new TimeSpan(hour, minute, 0)));

    [Fact]
    public void DockingUsesTheAvailableSideAndClampsToMonitorWorkArea()
    {
        var work = new RectInt32(-1200, 60, 1200, 800);
        var size = new SizeInt32(440, 300);
        Assert.Equal(new PointInt32(-880, 60),
            AquariumDisplay.Place(work, size, new RectInt32(-1120, 70, 232, 210), default, 8));
        Assert.Equal(new PointInt32(-710, 560),
            AquariumDisplay.Place(work, size, new RectInt32(-262, 740, 240, 200), default, 8));
    }
}
