using DeskBox.Controls.WidgetContents;
using DeskBox.Helpers;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class TreeWeatherSceneLayoutTests
{
    [Theory]
    [InlineData(80)]
    [InlineData(130)]
    [InlineData(260)]
    [InlineData(480)]
    [InlineData(960)]
    public void WeatherFillsTheTileWidthWhileTreeKeepsItsAspectRatio(double tileWidth)
    {
        double sceneWidth = TreeWeatherSceneLayout.SceneWidthForViewport(tileWidth);
        double scale = Math.Min(tileWidth / sceneWidth,
            TreeIllustrationLayout.DisplayHeight / TreeIllustrationLayout.Height);
        Assert.Equal(tileWidth, sceneWidth * scale, precision: 6);
        Assert.True(scale <= .5);
        Assert.Equal(tileWidth / 2, (sceneWidth - TreeIllustrationLayout.Width) / 2 * scale +
            TreeIllustrationLayout.Width * scale / 2, precision: 6);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    public void UnmeasuredViewportUsesTheNativeSceneWidth(double width) =>
        Assert.Equal(TreeIllustrationLayout.Width, TreeWeatherSceneLayout.SceneWidthForViewport(width));

    [Theory]
    [InlineData(260)]
    [InlineData(600)]
    [InlineData(1400)]
    public void PrecipitationFillsWiderScenesWithoutPushingTheStormCloudsAboveTheTile(double sceneWidth)
    {
        const double frameWidth = 320, frameHeight = 180, groundY = 246, originY = 170;
        var (scaleX, scaleY) = TreeWeatherSceneLayout.WeatherScale(sceneWidth, frameWidth, frameHeight);
        Assert.True(frameWidth * scaleX >= sceneWidth - 1e-6);
        Assert.InRange(groundY - originY * scaleY, 0, 1);
        Assert.Equal(TreeIllustrationLayout.Height, frameHeight * scaleY, precision: 6);
    }

    [Theory]
    [InlineData(WeatherCodeMapper.WeatherCondition.Clear, false)]
    [InlineData(WeatherCodeMapper.WeatherCondition.Cloudy, false)]
    [InlineData(WeatherCodeMapper.WeatherCondition.Drizzle, true)]
    [InlineData(WeatherCodeMapper.WeatherCondition.Rain, true)]
    [InlineData(WeatherCodeMapper.WeatherCondition.Snow, true)]
    [InlineData(WeatherCodeMapper.WeatherCondition.Thunderstorm, true)]
    public void PrecipitationStopsFallingLeaves(WeatherCodeMapper.WeatherCondition condition,
        bool suppressed)
    {
        var weather = new WeatherVisualSnapshot(0, condition, true, DateTimeOffset.UtcNow);
        Assert.Equal(suppressed, TreeWeatherSceneLayout.SuppressesFallingLeaves(weather));
    }

    [Fact]
    public void WeatherUsesPixelEffectsAndDisablesTheFormerLeafAnimation()
    {
        string source = File.ReadAllText(TestPaths.FromRepository(
            "src/DeskBox/Controls/WidgetContents/TreeWidgetContent.Weather.cs"))
            .Replace("\r\n", "\n", StringComparison.Ordinal);
        Assert.Contains("_weatherFrontLayer.SetWeather(WeatherVisualStateService.Instance.Snapshot)", source, StringComparison.Ordinal);
        Assert.Contains("_fallingLeaves.Stop()", source, StringComparison.Ordinal);
        Assert.DoesNotContain("AddClouds", source, StringComparison.Ordinal);
    }

    [Fact]
    public void CloudLanesHaveStaggeredShapesPositionsAndSpeeds()
    {
        var lanes = TreeWeatherSceneLayout.CloudLanes;
        Assert.True(lanes.Select(lane => lane.Shape).Distinct().Count() >= 3);
        Assert.True(lanes.Select(lane => lane.DurationSeconds).Distinct().Count() >= 3);
        Assert.True(lanes.Select(lane => lane.Top).Distinct().Count() >= 3);
        Assert.True(lanes.Select(lane => lane.Width).Distinct().Count() >= 3);
        Assert.NotEqual(lanes[1].OffsetX - lanes[0].OffsetX,
            lanes[2].OffsetX - lanes[1].OffsetX);
        Assert.All(lanes, lane => Assert.True(lane.Top + lane.Height <= 82));
    }

    [Fact]
    public void EveryCloudLaneContinuouslyCrossesTheSkyAndLoopsWithoutAVisibleJump()
    {
        double viewport = TreeIllustrationLayout.Width;
        foreach (CloudLane lane in TreeWeatherSceneLayout.CloudLanes)
        {
            double[] clouds = Enumerable.Range(0, TreeWeatherSceneLayout.CloudCopies)
                .Select(copy => lane.OffsetX + copy * TreeWeatherSceneLayout.CloudLoopDistance)
                .ToArray();

            for (int shift = 0; shift <= (int)TreeWeatherSceneLayout.CloudLoopDistance; shift++)
            {
                int visible = clouds.Count(x => x - shift < viewport &&
                    x - shift + lane.Width > 0);
                Assert.True(visible >= 1,
                    $"Cloud lane {lane.Shape} disappears after a {shift}-unit shift.");
            }

            double[] start = VisiblePositions(clouds, 0, viewport, lane.Width);
            double[] end = VisiblePositions(clouds, TreeWeatherSceneLayout.CloudLoopDistance,
                viewport, lane.Width);
            Assert.Equal(start, end);
        }
    }

    private static double[] VisiblePositions(double[] clouds, double shift, double viewport,
        double cloudWidth) =>
        clouds.Select(x => x - shift)
            .Where(x => x < viewport && x + cloudWidth > 0)
            .OrderBy(x => x)
            .ToArray();
}
