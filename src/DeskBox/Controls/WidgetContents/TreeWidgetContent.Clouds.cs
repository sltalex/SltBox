using DeskBox.Helpers;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Microsoft.UI.Xaml.Shapes;

namespace DeskBox.Controls.WidgetContents;

public sealed partial class TreeWidgetContent
{
    private readonly Canvas _weatherSkyLayer = new()
    {
        Width = TreeIllustrationLayout.Width,
        Height = TreeIllustrationLayout.Height,
        IsHitTestVisible = false,
        Clip = new RectangleGeometry { Rect = new Windows.Foundation.Rect(0, 0, TreeIllustrationLayout.Width, 82) }
    };
    private readonly List<CompositeTransform> _cloudTransforms = [];
    private readonly Storyboard _cloudMotion = new();
    private readonly Storyboard _sunMotion = new();
    private bool _legacyCloudsVisible;
    private bool _legacySunVisible;

    private void RenderLegacyClouds(WeatherCodeMapper.WeatherCondition? condition, bool isDay, bool force = false)
    {
        bool show = condition == WeatherCodeMapper.WeatherCondition.Cloudy;
        bool sun = condition == WeatherCodeMapper.WeatherCondition.Clear && isDay;
        if (!force && _legacyCloudsVisible == show && _legacySunVisible == sun) return;
        _legacyCloudsVisible = show;
        _legacySunVisible = sun;
        _cloudMotion.Stop();
        _sunMotion.Stop();
        _cloudMotion.Children.Clear();
        _sunMotion.Children.Clear();
        _cloudTransforms.Clear();
        _weatherSkyLayer.Children.Clear();
        if (show) AddClouds(dark: false);
        if (sun) AddSunshine();
        if (_motionRunning) StartWeatherMotion();
    }

    private void AddSunshine()
    {
        var glow = new Ellipse
        {
            Width = 80,
            Height = 80,
            Fill = Brush(100, 255, 204, 74),
            Opacity = .55,
            RenderTransformOrigin = new Windows.Foundation.Point(.5, .5),
            IsHitTestVisible = false
        };
        double offset = (_weatherSkyLayer.Width - TreeIllustrationLayout.Width) / 2;
        Canvas.SetLeft(glow, 180 + offset);
        Canvas.SetTop(glow, -5);
        _weatherSkyLayer.Children.Add(glow);

        double centerX = 220 + offset;
        const double centerY = 35;
        for (int i = 0; i < 8; i++)
        {
            double angle = i * Math.PI / 4;
            _weatherSkyLayer.Children.Add(new Line
            {
                X1 = centerX + Math.Cos(angle) * 29,
                Y1 = centerY + Math.Sin(angle) * 29,
                X2 = centerX + Math.Cos(angle) * 36,
                Y2 = centerY + Math.Sin(angle) * 36,
                Stroke = Brush(225, 255, 192, 71),
                StrokeThickness = 3,
                StrokeStartLineCap = PenLineCap.Round,
                StrokeEndLineCap = PenLineCap.Round
            });
        }
        AddEllipse(_weatherSkyLayer, 195 + offset, 10, 50, 50, 245, 255, 210, 90);
        AddEllipse(_weatherSkyLayer, 204 + offset, 17, 22, 14, 80, 255, 245, 197);

        var pulse = new DoubleAnimation
        {
            From = .38,
            To = .82,
            Duration = new Duration(TimeSpan.FromSeconds(2.6)),
            AutoReverse = true,
            RepeatBehavior = RepeatBehavior.Forever,
            EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut }
        };
        Storyboard.SetTarget(pulse, glow);
        Storyboard.SetTargetProperty(pulse, "Opacity");
        _sunMotion.Children.Add(pulse);
    }

    private void AddClouds(bool dark)
    {
        int copies = (int)Math.Ceiling(_weatherSkyLayer.Width / TreeWeatherSceneLayout.CloudLoopDistance) + 2;
        foreach (CloudLane lane in TreeWeatherSceneLayout.CloudLanes)
        {
            var transform = new CompositeTransform();
            _cloudTransforms.Add(transform);
            var train = new Canvas
            {
                Width = TreeWeatherSceneLayout.CloudLoopDistance * copies,
                Height = lane.Height,
                IsHitTestVisible = false,
                RenderTransform = transform
            };
            Canvas.SetTop(train, lane.Top);
            for (int copy = 0; copy < copies; copy++)
            {
                var cloud = CreateCloud(dark, lane);
                cloud.Opacity = lane.Opacity;
                Canvas.SetLeft(cloud, lane.OffsetX + copy * TreeWeatherSceneLayout.CloudLoopDistance);
                train.Children.Add(cloud);
            }
            _weatherSkyLayer.Children.Add(train);
            AddLoop(_cloudMotion, transform, "TranslateX", 0,
                -TreeWeatherSceneLayout.CloudLoopDistance, lane.DurationSeconds);
        }
    }

    private static Canvas CreateCloud(bool dark, CloudLane lane)
    {
        var cloud = new Canvas { Width = lane.Width, Height = lane.Height, IsHitTestVisible = false };
        byte red = dark ? (byte)85 : (byte)237;
        byte green = dark ? (byte)102 : (byte)244;
        byte blue = dark ? (byte)116 : (byte)248;
        switch (lane.Shape)
        {
            case CloudShape.Puffy:
                AddEllipse(cloud, 2, 22, 44, 18, 215, red, green, blue);
                AddEllipse(cloud, 17, 7, 46, 32, 235, red, green, blue);
                AddEllipse(cloud, 51, 19, 37, 21, 225, red, green, blue);
                AddRoundedRectangle(cloud, 12, 26, 68, 14, 230, red, green, blue);
                break;
            case CloudShape.Wispy:
                AddEllipse(cloud, 1, 17, 32, 10, 200, red, green, blue);
                AddEllipse(cloud, 19, 8, 29, 17, 220, red, green, blue);
                AddEllipse(cloud, 45, 15, 25, 11, 205, red, green, blue);
                AddRoundedRectangle(cloud, 9, 19, 54, 8, 225, red, green, blue);
                break;
            case CloudShape.Clustered:
                AddEllipse(cloud, 1, 17, 28, 17, 215, red, green, blue);
                AddEllipse(cloud, 15, 9, 27, 24, 230, red, green, blue);
                AddEllipse(cloud, 33, 3, 26, 29, 235, red, green, blue);
                AddEllipse(cloud, 50, 16, 27, 18, 215, red, green, blue);
                AddRoundedRectangle(cloud, 9, 24, 63, 10, 230, red, green, blue);
                break;
        }
        return cloud;
    }

    private static void AddLoop(Storyboard storyboard, DependencyObject target, string property,
        double from, double to, double seconds)
    {
        var animation = new DoubleAnimation
        {
            From = from,
            To = to,
            Duration = new Duration(TimeSpan.FromSeconds(seconds)),
            RepeatBehavior = RepeatBehavior.Forever
        };
        Storyboard.SetTarget(animation, target);
        Storyboard.SetTargetProperty(animation, property);
        storyboard.Children.Add(animation);
    }

    private static void AddRoundedRectangle(Canvas host, double x, double y, double width, double height,
        byte alpha, byte red, byte green, byte blue)
    {
        var rectangle = new Rectangle
        {
            Width = width, Height = height, RadiusX = height / 2, RadiusY = height / 2,
            Fill = Brush(alpha, red, green, blue)
        };
        Canvas.SetLeft(rectangle, x);
        Canvas.SetTop(rectangle, y);
        host.Children.Add(rectangle);
    }

    private static void AddEllipse(Canvas host, double x, double y, double width, double height,
        byte alpha, byte red, byte green, byte blue)
    {
        var ellipse = new Ellipse { Width = width, Height = height, Fill = Brush(alpha, red, green, blue) };
        Canvas.SetLeft(ellipse, x);
        Canvas.SetTop(ellipse, y);
        host.Children.Add(ellipse);
    }

    private static SolidColorBrush Brush(byte alpha, byte red, byte green, byte blue) =>
        new(Windows.UI.Color.FromArgb(alpha, red, green, blue));
}
