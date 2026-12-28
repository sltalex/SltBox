using System.Text.Json;
using DeskBox.Models;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class SavedWeatherCityTests
{
    [Fact]
    public void ExistingManualCityMigratesAndSurvivesSettingsRoundTrip()
    {
        var settings = new AppSettings
        {
            WeatherAutoLocation = false,
            WeatherCityName = "杭州",
            WeatherLatitude = 30.2741,
            WeatherLongitude = 120.1551
        };

        Assert.True(WeatherSettingsPolicy.NormalizeSavedCities(settings.Weather));
        string json = JsonSerializer.Serialize(settings, SettingsJsonContext.Default.AppSettings);
        AppSettings restored = JsonSerializer.Deserialize(json, SettingsJsonContext.Default.AppSettings)!;

        Assert.Equal(new SavedWeatherCity("杭州", 30.2741, 120.1551), Assert.Single(restored.Weather.WeatherSavedCities));
        Assert.Equal("杭州", restored.Weather.WeatherCityName);
        Assert.False(restored.Weather.WeatherAutoLocation);
        Assert.False(WeatherSettingsPolicy.NormalizeSavedCities(restored.Weather));
    }
}
