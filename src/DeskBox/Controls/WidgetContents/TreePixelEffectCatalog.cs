using System.Text.Json;
using DeskBox.Helpers;

namespace DeskBox.Controls.WidgetContents;

internal sealed record TreePixelEffectDefinition(string File, int Width, int Height, int Columns,
    int Frames, double Fps, double Duration, bool Loop, double OriginX, double OriginY)
{
    internal int FrameAt(double seconds) => Loop
        ? (int)(Math.Max(0, seconds) * Fps % Frames)
        : Math.Min(Frames - 1, (int)(Math.Max(0, seconds) * Fps));

    internal static IReadOnlyDictionary<string, TreePixelEffectDefinition> Load(string file)
    {
        using JsonDocument json = JsonDocument.Parse(System.IO.File.ReadAllText(file));
        var result = new Dictionary<string, TreePixelEffectDefinition>(StringComparer.Ordinal);
        foreach (JsonProperty item in json.RootElement.GetProperty("effects").EnumerateObject())
        {
            JsonElement value = item.Value;
            var definition = new TreePixelEffectDefinition(value.GetProperty("file").GetString()!,
                value.GetProperty("width").GetInt32(), value.GetProperty("height").GetInt32(),
                value.GetProperty("columns").GetInt32(), value.GetProperty("frames").GetInt32(),
                value.GetProperty("fps").GetDouble(), value.GetProperty("duration").GetDouble(),
                value.GetProperty("loop").GetBoolean(), value.GetProperty("origin")[0].GetDouble(),
                value.GetProperty("origin")[1].GetDouble());
            if (Path.GetFileName(definition.File) != definition.File || !definition.File.EndsWith(".png", StringComparison.Ordinal) ||
                definition.Width <= 0 || definition.Height <= 0 || definition.Columns <= 0 || definition.Frames <= 0 ||
                definition.Fps <= 0 || definition.Duration <= 0)
                throw new InvalidDataException($"Invalid tree effect: {item.Name}");
            result.Add(item.Name, definition);
        }
        return result;
    }
}

internal static class TreePixelEffectPolicy
{
    // Cloudy conditions use the original cloud rendering in both day and night.
    internal static string? Weather(WeatherCodeMapper.WeatherCondition? condition, bool isDay, DateOnly date) => condition switch
    {
        WeatherCodeMapper.WeatherCondition.Snow when date.Month is 12 or 1 or 2 => "weather/snow",
        WeatherCodeMapper.WeatherCondition.Rain or WeatherCodeMapper.WeatherCondition.Drizzle or
            WeatherCodeMapper.WeatherCondition.Thunderstorm => "weather/storm",
        WeatherCodeMapper.WeatherCondition.Clear when !isDay => (date.DayNumber % 3) switch
        {
            0 => "weather/fireflies",
            1 => "weather/shooting-stars",
            _ => null
        },
        WeatherCodeMapper.WeatherCondition.Clear when date.Month is >= 3 and <= 5 => "weather/cherry-blossoms",
        WeatherCodeMapper.WeatherCondition.Clear when date.Month is >= 9 and <= 11 => "weather/falling-leaves",
        _ => null
    };
}
