using System.Diagnostics;
using DeskBox.Services;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Foundation;

namespace DeskBox.Controls.WidgetContents;

/// <summary>Local transparent atlas playback. Decorative pixels never intercept tree actions.</summary>
internal sealed partial class TreePixelEffectsView : Canvas, IDisposable
{
    private static readonly string AssetRoot = Path.Combine(AppContext.BaseDirectory, "Assets", "Tree", "PixelFX");
    private static readonly Dictionary<string, WeakReference<BitmapImage>> Images = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Sprite> _ambient = new(StringComparer.Ordinal);
    private readonly List<Sprite> _bursts = [];
    private readonly DispatcherTimer _timer = new() { Interval = TimeSpan.FromSeconds(1d / 15) };
    private readonly Stopwatch _clock = new();
    private readonly Random _random = new();
    private IReadOnlyDictionary<string, TreePixelEffectDefinition> _catalog = new Dictionary<string, TreePixelEffectDefinition>();
    private string _weatherGroup = "";
    private IReadOnlyList<string> _weatherChoices = [];
    private double _weatherUntil;
    private double _butterflyAt = 8;
    private bool _night;
    private bool _active;
    private bool _disposed;

    internal TreePixelEffectsView()
    {
        Width = TreeIllustrationLayout.Width;
        Height = TreeIllustrationLayout.Height;
        IsHitTestVisible = false;
        Clip = new RectangleGeometry { Rect = new Rect(0, 0, Width, Height) };
        try { _catalog = TreePixelEffectDefinition.Load(Path.Combine(AssetRoot, "catalog.json")); }
        catch (Exception ex) when (ex is IOException or System.Text.Json.JsonException or InvalidDataException)
        { App.Log($"[TreePixelFX] Assets unavailable: {ex.Message}"); }
        _timer.Tick += Tick;
        Unloaded += Unload;
    }

    internal void SetWeather(WeatherVisualSnapshot? weather)
    {
        if (_disposed) return;
        bool night = weather?.IsDay == false;
        IReadOnlyList<string> choices = TreePixelEffectPolicy.Weather(weather?.Condition, !night, DateTime.Now.Month);
        string group = string.Join('|', choices);
        if (_weatherGroup != group)
        {
            _weatherGroup = group;
            _weatherChoices = choices;
            ChangeWeather();
        }
        if (!_ambient.ContainsKey("frog")) SetAmbient("frog", "critters/frog", 79, 238, .68);
        if (_night != night)
        {
            _night = night;
            if (night) SetAmbient("ghost", "critters/ghost", 192, 230, .55);
            else RemoveAmbient("ghost");
        }
    }

    internal void SetViewportWidth(double width)
    {
        if (_disposed || !double.IsFinite(width) || width <= 0 || Math.Abs(Width - width) < .1) return;
        double shift = (width - Width) / 2;
        Width = width;
        Clip = new RectangleGeometry { Rect = new Rect(0, 0, Width, Height) };
        foreach (Sprite sprite in _ambient.Values.Concat(_bursts))
            SetLeft(sprite.View, GetLeft(sprite.View) + shift);
        if (_ambient.TryGetValue("weather", out Sprite? weather))
            PlaceWeather(weather);
    }

    internal void SetActive(bool active)
    {
        if (_disposed) return;
        _active = active;
        if (active) { _clock.Start(); _timer.Start(); }
        else
        {
            _timer.Stop();
            _clock.Stop();
            ClearBursts();
        }
    }

    internal void Play(string id, double x, double y, double scale = 1)
    {
        if (!_active || _disposed || !WindowsCompatibilityService.ShouldAnimate) return;
        if (_bursts.Count >= 8) RemoveBurst(_bursts[0]);
        Sprite? sprite = Create(id, x, y, scale, _clock.Elapsed.TotalSeconds);
        if (sprite is not null) _bursts.Add(sprite);
    }

    private void ChangeWeather()
    {
        if (_weatherChoices.Count == 0)
        {
            RemoveAmbient("weather");
            return;
        }
        string? previous = _ambient.GetValueOrDefault("weather")?.Id;
        string[] choices = _weatherChoices.Where(id => id != previous).ToArray();
        string id = choices.Length > 0 ? choices[_random.Next(choices.Length)] : _weatherChoices[0];
        if (_catalog.TryGetValue(id, out var effect))
        {
            SetAmbient("weather", id, TreeIllustrationLayout.Width / 2, 246, Height / effect.Height);
            if (_ambient.TryGetValue("weather", out Sprite? weather)) PlaceWeather(weather);
        }
        _weatherUntil = _clock.Elapsed.TotalSeconds + _random.Next(35, 56);
    }

    private void PlaceWeather(Sprite weather)
    {
        // Widen the weather frame while keeping the clouds and ground at their original heights.
        (double scaleX, double scaleY) = TreeWeatherSceneLayout.WeatherScale(Width, weather.Effect.Width, weather.Effect.Height);
        weather.Place(Width / 2, 246, scaleX, scaleY);
    }

    private void SetAmbient(string key, string id, double x, double y, double scale)
    {
        RemoveAmbient(key);
        Sprite? sprite = Create(id, x, y, scale, _clock.Elapsed.TotalSeconds);
        if (sprite is not null)
        {
            _ambient[key] = sprite;
            // The weather is behind the small grass residents and transient collection effects.
            SetZIndex(sprite.View, key == "weather" ? 0 : 1);
        }
    }

    private Sprite? Create(string id, double x, double y, double scale, double started)
    {
        if (!_catalog.TryGetValue(id, out var effect)) return null;
        if (!Images.TryGetValue(id, out var reference) || !reference.TryGetTarget(out var bitmap))
        {
            bitmap = new BitmapImage(new Uri($"ms-appx:///Assets/Tree/PixelFX/{effect.File}"));
            Images[id] = new WeakReference<BitmapImage>(bitmap);
        }
        var sprite = new Sprite(id, effect, bitmap, scale, started);
        SetLeft(sprite.View, x + (Width - TreeIllustrationLayout.Width) / 2 - effect.OriginX * scale);
        SetTop(sprite.View, y - effect.OriginY * scale);
        SetZIndex(sprite.View, 2);
        Children.Add(sprite.View);
        return sprite;
    }

    private void Tick(object? sender, object args)
    {
        if (!_active || !IsLoaded || !WindowsCompatibilityService.ShouldAnimate) { SetActive(false); return; }
        double now = _clock.Elapsed.TotalSeconds;
        if (_weatherChoices.Count > 1 && now >= _weatherUntil) ChangeWeather();
        if (now >= _butterflyAt)
        {
            SetAmbient("butterfly", "critters/butterfly", _random.Next(102, 173), 208, .65);
            _butterflyAt = now + _random.Next(35, 76);
        }
        if (_ambient.TryGetValue("butterfly", out Sprite? butterfly) && now - butterfly.Started >= 9.6)
            RemoveAmbient("butterfly");
        foreach (Sprite sprite in _ambient.Values) sprite.Draw(now);
        foreach (Sprite sprite in _bursts.ToArray())
        {
            if (now - sprite.Started >= sprite.Effect.Duration) RemoveBurst(sprite);
            else sprite.Draw(now);
        }
    }

    private void RemoveAmbient(string key)
    {
        if (_ambient.Remove(key, out Sprite? sprite)) Children.Remove(sprite.View);
    }
    private void RemoveBurst(Sprite sprite) { Children.Remove(sprite.View); _bursts.Remove(sprite); }
    private void ClearBursts() { foreach (Sprite sprite in _bursts.ToArray()) RemoveBurst(sprite); }
    private void Unload(object sender, RoutedEventArgs args) => SetActive(false);
    public void Dispose()
    {
        SetActive(false);
        _disposed = true;
        _timer.Tick -= Tick;
        Unloaded -= Unload;
        Children.Clear();
        _ambient.Clear();
    }

    private sealed class Sprite
    {
        internal readonly string Id;
        internal readonly TreePixelEffectDefinition Effect;
        internal readonly Canvas View;
        internal readonly double Started;
        private readonly TranslateTransform _translation = new();
        private readonly double _scale;
        private int _frame = -1;
        internal Sprite(string id, TreePixelEffectDefinition effect, BitmapImage bitmap, double scale, double started)
        {
            Id = id; Effect = effect; Started = started; _scale = scale;
            View = new Canvas { Width = effect.Width * scale, Height = effect.Height * scale,
                IsHitTestVisible = false, Clip = new RectangleGeometry { Rect = new Rect(0, 0, effect.Width * scale, effect.Height * scale) } };
            View.Children.Add(new Image { Source = bitmap, Stretch = Stretch.Fill, IsHitTestVisible = false,
                Width = effect.Columns * effect.Width * scale,
                Height = Math.Ceiling((double)effect.Frames / effect.Columns) * effect.Height * scale,
                RenderTransform = _translation });
            Draw(started);
        }
        internal void Draw(double now)
        {
            int frame = Effect.FrameAt(now - Started);
            if (frame == _frame) return;
            _frame = frame;
            _translation.X = -(frame % Effect.Columns) * Effect.Width * _scale;
            _translation.Y = -(frame / Effect.Columns) * Effect.Height * _scale;
        }
        internal void Place(double x, double y, double scaleX, double scaleY)
        {
            View.RenderTransform = new ScaleTransform { ScaleX = scaleX / _scale, ScaleY = scaleY / _scale };
            SetLeft(View, x - Effect.OriginX * scaleX);
            SetTop(View, y - Effect.OriginY * scaleY);
        }
    }
}
