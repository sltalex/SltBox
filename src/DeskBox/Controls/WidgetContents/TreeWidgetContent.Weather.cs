using DeskBox.Helpers;
using DeskBox.Models;
using DeskBox.Services;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace DeskBox.Controls.WidgetContents;

public sealed partial class TreeWidgetContent
{
    private readonly WeatherService _treeWeatherService = new();
    private DateTimeOffset _nextTreeWeatherAttempt;
    private bool _treeWeatherRefreshRunning;
    private readonly TreePixelEffectsView _weatherFrontLayer = new();

    private void ResizeWeatherViewport(double displayWidth)
    {
        if (_disposed || !double.IsFinite(displayWidth) || displayWidth <= 0) return;
        double width = TreeWeatherSceneLayout.SceneWidthForViewport(displayWidth);
        if (Math.Abs(_drawing.Width - width) < .1) return;
        _drawing.Width = width;
        _weatherFrontLayer.SetViewportWidth(width);
        _weatherSkyLayer.Width = width;
        _weatherSkyLayer.Clip = new RectangleGeometry
        {
            Rect = new Windows.Foundation.Rect(0, 0, width, 82)
        };
        // Rebuild only the sky tracks; the centered tree and its hit targets keep their scale.
        RenderLegacyClouds(WeatherVisualStateService.Instance.Snapshot?.Condition,
            WeatherVisualStateService.Instance.Snapshot?.IsDay == true, force: true);
    }

    private async Task RefreshTreeWeatherIfDueAsync()
    {
        DateTimeOffset now = DateTimeOffset.UtcNow;
        if (_disposed || !_visible || _treeWeatherRefreshRunning || now < _nextTreeWeatherAttempt ||
            WeatherVisualStateService.Instance.Snapshot is { } current &&
            now - current.FetchedAtUtc < TimeSpan.FromMinutes(30)) return;

        _treeWeatherRefreshRunning = true;
        _nextTreeWeatherAttempt = now.AddMinutes(2);
        try
        {
            AppSettings settings = App.Current.SettingsService.Settings;
            WeatherCacheState cached = await WeatherCacheStore.Current.LoadAsync();
            (double latitude, double longitude, string name)? location = null;
            if (!settings.Weather.WeatherAutoLocation)
            {
                if (settings.Weather.WeatherLatitude != 0 || settings.Weather.WeatherLongitude != 0)
                    location = (settings.Weather.WeatherLatitude, settings.Weather.WeatherLongitude, settings.Weather.WeatherCityName);
                else if (!string.IsNullOrWhiteSpace(settings.Weather.WeatherCityName))
                {
                    var city = await _treeWeatherService.ResolveCityAsync(settings.Weather.WeatherCityName,
                        App.Current.LocalizationService.ApiLanguageCode);
                    if (city is not null)
                        location = (city.Latitude, city.Longitude, city.DisplayName);
                }
            }
            else
            {
                var detected = await WindowsLocationHelper.GetLocationAsync(App.Current.LocalizationService);
                if (detected is { } found)
                {
                    location = (found.Lat, found.Lon, found.Name);
                    await _treeWeatherService.SaveResolvedLocationAsync(found.Lat, found.Lon, found.Name, now);
                }
            }

            if (location is null && cached.LastLocation is { IsValid: true } saved)
                location = (saved.Latitude, saved.Longitude, saved.Name);
            if (location is null && cached.LastForecast is { IsValid: true } forecast)
                location = (forecast.Latitude, forecast.Longitude, forecast.LocationName);
            location ??= (39.9042, 116.4074, "北京");

            WeatherData? data = await _treeWeatherService.GetWeatherAsync(
                location.Value.latitude, location.Value.longitude, location.Value.name,
                cacheDuration: TimeSpan.FromMinutes(30));
            if (data is null || data.IsStale || _disposed) return;
            WeatherVisualStateService.Instance.Publish(data, _treeWeatherService.ForecastFetchedAtUtc);
            if (WeatherVisualStateService.Instance.Snapshot is not null)
                _nextTreeWeatherAttempt = DateTimeOffset.UtcNow.AddMinutes(30);
        }
        catch (Exception ex)
        {
            App.Log($"[Tree] Weather refresh failed: {ex.GetType().Name}");
        }
        finally { _treeWeatherRefreshRunning = false; }
    }

    private void RenderWeatherEffects()
    {
        _weatherFrontLayer.SetWeather(WeatherVisualStateService.Instance.Snapshot);
        RenderLegacyClouds(WeatherVisualStateService.Instance.Snapshot?.Condition,
            WeatherVisualStateService.Instance.Snapshot?.IsDay == true);
        // PixelFX owns falling leaves as part of the selected sunny-weather effect.
        _fallingLeaves.Stop();
        _fallingLeafLayer.Visibility = Visibility.Collapsed;
    }

    private void StartWeatherMotion()
    {
        bool active = _visible && IsLoaded && WindowsCompatibilityService.ShouldAnimate &&
            (!_visualSettings.UseThreeD || _threeDFailed);
        _weatherFrontLayer.SetActive(active);
        if (active && _cloudMotion.Children.Count > 0) _cloudMotion.Begin();
        else _cloudMotion.Stop();
        if (active && _sunMotion.Children.Count > 0) _sunMotion.Begin();
        else _sunMotion.Stop();
    }

    private void StopWeatherMotion()
    {
        _weatherFrontLayer.SetActive(false);
        _cloudMotion.Stop();
        _sunMotion.Stop();
        foreach (CompositeTransform transform in _cloudTransforms) transform.TranslateX = 0;
    }

    private void PlayTreePixelEffect(string id, double x, double y, double scale = 1)
    {
        if (_visualSettings.UseThreeD && !_threeDFailed && _tree3D?.IsReady == true)
            _tree3D.PlayPixelEffect(id, x, y, scale);
        else _weatherFrontLayer.Play(id, x, y, scale);
    }
}
