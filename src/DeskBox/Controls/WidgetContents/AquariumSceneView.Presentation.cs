using System.Numerics;
using DeskBox.Services;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Hosting;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.UI;

namespace DeskBox.Controls.WidgetContents;

public sealed partial class AquariumSceneView
{
    private readonly CompositeTransform _camera = new() { CenterX = SceneWidth / 2, CenterY = SceneHeight / 2 };
    private readonly DispatcherTimer _orbitTimer = new() { Interval = TimeSpan.FromMilliseconds(40) };
    private readonly DispatcherTimer _lightTimer = new() { Interval = TimeSpan.FromMinutes(1) };
    private readonly DispatcherTimer _detailsTimer = new() { Interval = TimeSpan.FromSeconds(4) };
    private readonly Border _details = new()
    {
        CornerRadius = new CornerRadius(12), Padding = new Thickness(10), Margin = new Thickness(10, 0, 10, 10),
        Background = new SolidColorBrush(ColorHelper.FromArgb(240, 9, 41, 54)),
        HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Bottom,
        Visibility = Visibility.Collapsed, MaxWidth = 330
    };
    private readonly List<(UIElement Element, DispatcherTimer Timer)> _bursts = [];
    private Rectangle? _lightFilter;
    private AquariumLight _light = AquariumLight.Auto;
    private bool _showNames = true;
    private Point? _orbitStart;
    private double _startAngle;
    private double _startElevation;
    private double _angle;
    private double _elevation;
    private double _zoom = 1;
    private double _phase;

    internal bool AutoOrbit => _orbitTimer.IsEnabled;
    internal void UpdateInventory(IReadOnlyList<AquariumInventoryItem> inventory) => _inventory = inventory;

    private void InitializePresentation()
    {
        _canvas.RenderTransform = _camera;
        _root.Children.Add(_details);
        _detailsTimer.Tick += (_, _) => DismissDetails();
        _details.PointerEntered += (_, _) => _detailsTimer.Stop();
        _details.PointerExited += (_, _) => _detailsTimer.Start();
        _lightTimer.Tick += (_, _) => UpdateLighting();
        Loaded += (_, _) => { if (_visible && !IsEditing) _lightTimer.Start(); UpdateLighting(); };

        _root.PointerPressed += (_, e) =>
        {
            if (IsEditing || !e.GetCurrentPoint(_root).Properties.IsLeftButtonPressed) return;
            _orbitStart = e.GetCurrentPoint(_root).Position;
            _startAngle = _angle;
            _startElevation = _elevation;
        };
        _root.PointerMoved += (_, e) =>
        {
            if (_orbitStart is not { } start || !e.GetCurrentPoint(_root).Properties.IsLeftButtonPressed) return;
            Point point = e.GetCurrentPoint(_root).Position;
            double dx = point.X - start.X, dy = point.Y - start.Y;
            if (Math.Abs(dx) + Math.Abs(dy) < 5) return;
            if (!_root.CapturePointer(e.Pointer)) return;
            SetAutoOrbit(false);
            _angle = Math.Clamp(_startAngle + dx / 150, -1, 1);
            _elevation = Math.Clamp(_startElevation + dy / 140, -1, 1);
            ApplyCamera();
        };
        _root.PointerReleased += (_, _) => EndOrbit();
        _root.PointerCanceled += (_, _) => EndOrbit();
        _root.PointerCaptureLost += (_, _) => _orbitStart = null;
        _root.PointerWheelChanged += (_, e) =>
        {
            if (IsEditing) return;
            _zoom = Math.Clamp(_zoom + Math.Sign(e.GetCurrentPoint(_root).Properties.MouseWheelDelta) * .10, 1, 1.8);
            ApplyCamera();
            e.Handled = true;
        };
        _orbitTimer.Tick += (_, _) =>
        {
            _phase += .022;
            _angle = .8 * Math.Sin(_phase);
            _elevation = .20 * Math.Cos(_phase);
            ApplyCamera();
        };
    }

    private void EndOrbit()
    {
        _orbitStart = null;
        _root.ReleasePointerCaptures();
    }

    internal void ConfigureDisplay(AquariumLight light, bool showNames)
    {
        _light = light;
        _showNames = showNames;
        foreach (var item in _objects.Values)
            if (item.NameBadge is { } badge) badge.Visibility = showNames ? Visibility.Visible : Visibility.Collapsed;
        UpdateLighting();
    }

    internal void SetAutoOrbit(bool enabled)
    {
        if (enabled && _visible && IsLoaded && _animationEnabled && WindowsCompatibilityService.ShouldAnimate)
        {
            _phase = Math.Asin(Math.Clamp(_angle / .8, -1, 1));
            _orbitTimer.Start();
        }
        else _orbitTimer.Stop();
    }

    internal void ResetCamera()
    {
        SetAutoOrbit(false);
        _angle = _elevation = 0;
        _zoom = 1;
        ApplyCamera();
    }

    private void ApplyCamera()
    {
        if (IsEditing) return;
        _camera.ScaleX = _zoom * (1 + Math.Abs(_angle) * .055);
        _camera.ScaleY = _zoom * (1 + Math.Abs(_elevation) * .06);
        _camera.SkewX = _angle * 4;
        _camera.SkewY = _elevation * 2;
        foreach (var item in _objects.Values)
            ApplyDepth(item.Host, Canvas.GetZIndex(item.Host));
    }

    private void ApplyDepth(Border host, int layer)
    {
        double depth = AquariumDisplay.Depth(layer);
        host.Opacity = .72 + .28 * depth;
        if (host.RenderTransform is not TranslateTransform shift)
        {
            shift = new TranslateTransform();
            host.RenderTransform = shift;
        }
        shift.X = (depth - .3) * _angle * 58;
        shift.Y = (depth - .3) * _elevation * 28;
    }

    private static LinearGradientBrush Gradient(Color start, Color end) => new()
    {
        StartPoint = new Point(.5, 0), EndPoint = new Point(.5, 1),
        GradientStops = { new GradientStop { Color = start }, new GradientStop { Color = end, Offset = 1 } }
    };

    private void AddGlassAndSurface()
    {
        _lightFilter = new Rectangle { Width = SceneWidth, Height = SceneHeight, IsHitTestVisible = false };
        Canvas.SetZIndex(_lightFilter, 99);
        _canvas.Children.Add(_lightFilter);
        UpdateLighting();
        var surface = new Rectangle
        {
            Width = SceneWidth, Height = 68, IsHitTestVisible = false,
            Fill = Gradient(ColorHelper.FromArgb(175, 145, 245, 252), ColorHelper.FromArgb(0, 117, 225, 247))
        };
        Canvas.SetZIndex(surface, 106);
        _canvas.Children.Add(surface);
        for (int band = 0; band < 3; band++)
        {
            var ripple = new Polyline
            {
                Stroke = new SolidColorBrush(ColorHelper.FromArgb((byte)(160 - band * 36), 214, 252, 255)),
                StrokeThickness = 2 - band * .35, IsHitTestVisible = false
            };
            for (int x = -48; x <= SceneWidth + 48; x += 12)
                ripple.Points.Add(new Point(x + 48, 25 + band * 13 + (4 + band) * Math.Sin(x / 70d + band)));
            Canvas.SetLeft(ripple, -48);
            Canvas.SetZIndex(ripple, 107);
            _canvas.Children.Add(ripple);
            ElementCompositionPreview.SetIsTranslationEnabled(ripple, true);
            var visual = ElementCompositionPreview.GetElementVisual(ripple);
            AddScalar(visual, "Translation.X", 4 + band, (0, -22), (.5f, 26), (1, -22));
            AddScalar(visual, "Translation.Y", 4.5 + band, (0, 0), (.5f, 4), (1, 0));
        }
        var glass = new Border
        {
            Width = SceneWidth, Height = SceneHeight, IsHitTestVisible = false,
            CornerRadius = new CornerRadius(10), BorderThickness = new Thickness(6, 4, 6, 9),
            BorderBrush = Gradient(ColorHelper.FromArgb(224, 200, 253, 255), ColorHelper.FromArgb(175, 14, 56, 71))
        };
        Canvas.SetZIndex(glass, 110);
        _canvas.Children.Add(glass);
    }

    private void UpdateLighting()
    {
        if (_lightFilter is null) return;
        var (top, bottom) = AquariumDisplay.ResolveLight(_light, DateTime.Now.TimeOfDay) switch
        {
            AquariumLight.Sunset => (ColorHelper.FromArgb(85, 247, 159, 87), ColorHelper.FromArgb(83, 79, 39, 86)),
            AquariumLight.DeepSea => (ColorHelper.FromArgb(80, 28, 77, 154), ColorHelper.FromArgb(151, 4, 15, 48)),
            _ => (ColorHelper.FromArgb(61, 108, 239, 247), ColorHelper.FromArgb(14, 21, 118, 155))
        };
        _lightFilter.Fill = Gradient(top, bottom);
    }

    private void MakeInspectable(SceneObject item)
    {
        var label = new TextBlock
        {
            Text = item.Product.Name, FontSize = 15, Foreground = new SolidColorBrush(Colors.White),
            TextTrimming = TextTrimming.CharacterEllipsis, HorizontalAlignment = HorizontalAlignment.Center
        };
        var badge = new Border
        {
            Child = label, Padding = new Thickness(5, 1, 5, 1), CornerRadius = new CornerRadius(6),
            Background = new SolidColorBrush(ColorHelper.FromArgb(190, 4, 31, 42)),
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Top,
            Visibility = _showNames ? Visibility.Visible : Visibility.Collapsed
        };
        item.NameBadge = badge;
        var layers = new Grid { IsHitTestVisible = false };
        item.Host.Child = null;
        layers.Children.Add(item.Image);
        layers.Children.Add(badge);
        item.Host.Child = layers;
        badge.RenderTransformOrigin = new Point(.5, .5);
        badge.RenderTransform = new ScaleTransform();
        // Keep names readable when the fish's swimming sprite turns around.
        var badgeVisual = ElementCompositionPreview.GetElementVisual(badge);
        var fishVisual = ElementCompositionPreview.GetElementVisual(item.Host);
        badge.SizeChanged += (_, e) =>
            badgeVisual.CenterPoint = new Vector3((float)(e.NewSize.Width / 2), (float)(e.NewSize.Height / 2), 0);
        using (var mirror = badgeVisual.Compositor.CreateExpressionAnimation("fish.Scale.X < 0.0 ? -1.0 : 1.0"))
        {
            mirror.SetReferenceParameter("fish", fishVisual);
            badgeVisual.StartAnimation("Scale.X", mirror);
        }
        item.Host.Tapped += (_, e) =>
        {
            Inspect(item);
            if (_motionRunning)
            {
                ElementCompositionPreview.SetIsTranslationEnabled(item.Image, true);
                var visual = ElementCompositionPreview.GetElementVisual(item.Image);
                using var nudge = visual.Compositor.CreateScalarKeyFrameAnimation();
                nudge.Duration = TimeSpan.FromMilliseconds(630);
                nudge.InsertKeyFrame(0, 0);
                nudge.InsertKeyFrame(.28f, Canvas.GetLeft(item.Host) < SceneWidth / 2 ? 21 : -21);
                nudge.InsertKeyFrame(1, 0);
                visual.StartAnimation("Translation.X", nudge);
                Splash(e.GetPosition(_canvas), false);
            }
            e.Handled = true;
        };
    }

    private void Inspect(SceneObject item)
    {
        var strings = App.Current.LocalizationService;
        string category = strings.T("Aquarium.Category." + item.Product.Category);
        int count = _inventory.Count(entry => entry.ItemId == item.Product.Id);
        var details = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
        details.Children.Add(new Image { Source = Asset(item.Product.AssetKey), Width = 45, Height = 36 });
        details.Children.Add(new TextBlock
        {
            Text = $"{item.Product.Name}\n{category} · {strings.Format("Aquarium.Desktop.Owned", count)}",
            Foreground = new SolidColorBrush(Colors.White), TextWrapping = TextWrapping.WrapWholeWords
        });
        _details.Child = details;
        _details.Visibility = Visibility.Visible;
        _detailsTimer.Stop();
        _detailsTimer.Start();
    }

    private void DismissDetails()
    {
        _detailsTimer.Stop();
        _details.Visibility = Visibility.Collapsed;
        _details.Child = null;
    }

    internal void ShowNewFish(IEnumerable<string> instanceIds)
    {
        if (IsEditing || !_motionRunning) return;
        foreach (string id in instanceIds.Take(4))
            if (_objects.TryGetValue(id, out var item) && IsAnimatedCreature(item.Product.Category))
                Splash(new Point(item.Placement.X * SceneWidth, 46), true);
    }

    private void Splash(Point point, bool entry)
    {
        while (_bursts.Count >= 8) RemoveBurst(_bursts[0].Element, _bursts[0].Timer);
        var burst = new Canvas { IsHitTestVisible = false };
        Canvas.SetLeft(burst, point.X);
        Canvas.SetTop(burst, point.Y);
        Canvas.SetZIndex(burst, 120);
        _canvas.Children.Add(burst);
        for (int i = 0; i < 6; i++)
        {
            double size = (entry ? 8 : 5) + i % 3 * 3;
            var bubble = new Ellipse
            {
                Width = size, Height = size, StrokeThickness = 1.6,
                Stroke = new SolidColorBrush(ColorHelper.FromArgb(225, 202, 250, 255))
            };
            burst.Children.Add(bubble);
            ElementCompositionPreview.SetIsTranslationEnabled(bubble, true);
            var visual = ElementCompositionPreview.GetElementVisual(bubble);
            using var move = visual.Compositor.CreateVector3KeyFrameAnimation();
            move.Duration = TimeSpan.FromMilliseconds(850);
            move.InsertKeyFrame(0, Vector3.Zero);
            move.InsertKeyFrame(.55f, new Vector3((i - 2.5f) * 14, entry ? -24 - i * 3 : -26 - i * 4, 0));
            move.InsertKeyFrame(1, new Vector3((i - 2.5f) * 20, entry ? 17 + i : -57 - i * 5, 0));
            visual.StartAnimation("Translation", move);
            using var fade = visual.Compositor.CreateScalarKeyFrameAnimation();
            fade.Duration = move.Duration;
            fade.InsertKeyFrame(1, 0);
            visual.StartAnimation("Opacity", fade);
        }
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(900) };
        _bursts.Add((burst, timer));
        timer.Tick += (_, _) => RemoveBurst(burst, timer);
        timer.Start();
    }

    private void RemoveBurst(UIElement element, DispatcherTimer timer)
    {
        timer.Stop();
        _canvas.Children.Remove(element);
        _bursts.Remove((element, timer));
    }

    private void ClearPresentation()
    {
        _lightFilter = null;
        DismissDetails();
        foreach (var burst in _bursts.ToArray()) RemoveBurst(burst.Element, burst.Timer);
    }

    private void StopPresentation()
    {
        EndOrbit();
        _orbitTimer.Stop();
        _lightTimer.Stop();
        DismissDetails();
    }
}
