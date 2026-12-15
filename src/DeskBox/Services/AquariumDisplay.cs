using Windows.Graphics;

namespace DeskBox.Services;

public enum AquariumLight { Auto, Daylight, Sunset, DeepSea }
public enum AquariumControls { Hover, Always, Hidden }

internal static class AquariumDisplay
{
    internal static AquariumLight ResolveLight(AquariumLight light, TimeSpan time) => light != AquariumLight.Auto
        ? light
        : time.TotalMinutes switch
        {
            >= 360 and < 1020 => AquariumLight.Daylight,
            >= 1020 and < 1170 => AquariumLight.Sunset,
            _ => AquariumLight.DeepSea
        };

    internal static double Depth(int layer) =>
        (Math.Clamp(layer, AquariumLayer.Min, AquariumLayer.Max) - AquariumLayer.Min) / (AquariumLayer.Count - 1d);

    internal static PointInt32 Place(RectInt32 work, SizeInt32 size, RectInt32? pet, PointInt32 preferred, int gap)
    {
        if (pet is RectInt32 cat)
        {
            int right = cat.X + cat.Width + gap;
            int left = cat.X - size.Width - gap;
            int rightRoom = work.X + work.Width - right;
            int leftRoom = cat.X - gap - work.X;
            preferred = new(rightRoom >= size.Width || rightRoom >= leftRoom ? right : left,
                cat.Y + cat.Height - size.Height);
        }
        return new(
            Math.Clamp(preferred.X, work.X, work.X + Math.Max(0, work.Width - size.Width)),
            Math.Clamp(preferred.Y, work.Y, work.Y + Math.Max(0, work.Height - size.Height)));
    }
}
