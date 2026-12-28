using DeskBox.Controls.WidgetContents;
using DeskBox.Helpers;

namespace DeskBox.Tests;

public sealed class TreePixelEffectsTests
{
    [Theory]
    [InlineData(2, true)]
    [InlineData(2, false)]
    [InlineData(3, true)]
    [InlineData(3, false)]
    public void PartlyCloudyAndOvercastUseLegacyCloudsInsteadOfPixelWeather(int code, bool day)
    {
        var condition = WeatherCodeMapper.GetCondition(code);
        Assert.Equal(WeatherCodeMapper.WeatherCondition.Cloudy, condition);
        for (int month = 1; month <= 12; month++)
            Assert.Null(TreePixelEffectPolicy.Weather(condition, day, new DateOnly(2026, month, 1)));
    }

    [Theory]
    [InlineData(WeatherCodeMapper.WeatherCondition.Rain, true, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Rain, false, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Drizzle, false, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Thunderstorm, true, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Snow, false, "weather/snow")]
    public void PrecipitationOverridesNight(
        WeatherCodeMapper.WeatherCondition condition, bool day, string expected) =>
        Assert.Equal(expected, TreePixelEffectPolicy.Weather(condition, day, new DateOnly(2026, 12, 1)));

    [Fact]
    public void ClearNightSelectsOneEffectOrNonePerLocalDate()
    {
        DateOnly firstDate = new(2026, 12, 31);
        string?[] effects = Enumerable.Range(0, 3).Select(offset =>
            TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Clear, false, firstDate.AddDays(offset))).ToArray();
        Assert.Contains("weather/fireflies", effects);
        Assert.Contains("weather/shooting-stars", effects);
        Assert.Contains(null, effects);
        for (int offset = 0; offset < effects.Length; offset++)
        {
            DateOnly date = firstDate.AddDays(offset);
            Assert.Null(TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Fog, false, date));
            Assert.Equal(effects[offset], TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Clear, false, date));
        }
    }

    [Theory]
    [InlineData(1, null)]
    [InlineData(2, null)]
    [InlineData(3, "weather/cherry-blossoms")]
    [InlineData(4, "weather/cherry-blossoms")]
    [InlineData(5, "weather/cherry-blossoms")]
    [InlineData(6, null)]
    [InlineData(7, null)]
    [InlineData(8, null)]
    [InlineData(9, "weather/falling-leaves")]
    [InlineData(10, "weather/falling-leaves")]
    [InlineData(11, "weather/falling-leaves")]
    [InlineData(12, null)]
    public void SunnyDayParticlesFollowTheCalendarSeason(int month, string? expected)
    {
        Assert.Equal(expected, TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Clear, true, new DateOnly(2026, month, 1)));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void SnowOnlyAppearsInWinterDuringSnowyWeather(bool day)
    {
        for (int month = 1; month <= 12; month++)
        {
            var effect = TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Snow, day, new DateOnly(2026, month, 1));
            Assert.Equal(month is 12 or 1 or 2 ? "weather/snow" : null, effect);
        }
    }

    [Fact]
    public void AtlasMetadataHasAllRequestedEffectsAndSafeFrameBoundaries()
    {
        string root = TestPaths.FromRepository("src/DeskBox/Assets/Tree/PixelFX");
        var catalog = TreePixelEffectDefinition.Load(Path.Combine(root, "catalog.json"));
        string[] ids = ["weather/fireflies", "weather/shooting-stars", "weather/god-rays",
            "weather/falling-leaves", "weather/cherry-blossoms", "weather/storm", "weather/snow",
            "holy/feather-burst", "spawn/coin-drop", "critters/frog", "critters/ghost", "critters/butterfly"];
        Assert.Equal(ids.Order(), catalog.Keys.Order());
        foreach (var effect in catalog.Values)
        {
            Assert.True(File.Exists(Path.Combine(root, effect.File)));
            Assert.Equal(0, effect.FrameAt(-1));
            Assert.Equal(effect.Frames - 1, effect.FrameAt((effect.Frames - .01) / effect.Fps));
            Assert.Equal(effect.Loop ? 0 : effect.Frames - 1, effect.FrameAt(effect.Frames / effect.Fps));
            Assert.True(effect.Columns * effect.Width <= 4096);
            Assert.True(Math.Ceiling((double)effect.Frames / effect.Columns) * effect.Height <= 4096);
        }
        Assert.True(File.Exists(Path.Combine(root, "LICENSE")));
        Assert.True(File.Exists(Path.Combine(root, "NOTICE.md")));
    }
}
