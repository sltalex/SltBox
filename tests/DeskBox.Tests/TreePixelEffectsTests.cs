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
        Assert.Empty(TreePixelEffectPolicy.Weather(condition, day));
    }

    [Theory]
    [InlineData(WeatherCodeMapper.WeatherCondition.Rain, true, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Rain, false, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Drizzle, false, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Thunderstorm, true, "weather/storm")]
    [InlineData(WeatherCodeMapper.WeatherCondition.Snow, false, "weather/snow")]
    public void PrecipitationOverridesNight(
        WeatherCodeMapper.WeatherCondition condition, bool day, string expected) =>
        Assert.Equal([expected], TreePixelEffectPolicy.Weather(condition, day));

    [Fact]
    public void DryNightsAndSunnyDaysUseTheRemainingRequestedEffects()
    {
        Assert.Equal(["weather/fireflies", "weather/shooting-stars"],
            TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Clear, false));
        Assert.Empty(TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Cloudy, false));
        Assert.Equal(["weather/falling-leaves", "weather/cherry-blossoms"],
            TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Clear, true));
        Assert.Empty(TreePixelEffectPolicy.Weather(null, true));
        Assert.Empty(TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Cloudy, true));
        Assert.Empty(TreePixelEffectPolicy.Weather(WeatherCodeMapper.WeatherCondition.Fog, true));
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
