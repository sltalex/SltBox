using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace DeskBox.Views.SettingsSections;

public sealed partial class SevenPawsSettingsSection
{
    private static readonly Dictionary<string, string[]> EffectPaletteDefaults = new()
    {
        ["fireflies"] = ["#2a3a10", "#5a7a1a", "#9ad02a", "#d6ff5a", "#f4ffb8", "#ffffff"],
        ["hit_spark"] = ["#4a1712", "#c9281f", "#f2561d", "#ff8a2a", "#ffe26b", "#fff3a6", "#ffffff"]
    };
    private readonly Dictionary<string, string[]> _paletteDrafts = new();
    private string _paletteItem = "";

    private void TogglePalette(string item, JsonObject me)
    {
        if (_paletteItem == item) _paletteItem = "";
        else
        {
            _paletteItem = item;
            if (!_paletteDrafts.ContainsKey(item))
            {
                var saved = me["care"]?["effect_palettes"] is JsonObject palettes ? palettes[item] as JsonArray : null;
                _paletteDrafts[item] = saved?.Select(color => color!.GetValue<string>()).ToArray() ?? [.. EffectPaletteDefaults[item]];
            }
        }
        Render();
    }

    private static bool TryPaletteColor(string text, out Windows.UI.Color color)
    {
        color = default;
        if (!Regex.IsMatch(text, "\\A#[0-9a-fA-F]{6}\\z")) return false;
        color = Windows.UI.Color.FromArgb(255,
            byte.Parse(text.AsSpan(1, 2), NumberStyles.HexNumber),
            byte.Parse(text.AsSpan(3, 2), NumberStyles.HexNumber),
            byte.Parse(text.AsSpan(5, 2), NumberStyles.HexNumber));
        return true;
    }

    private void AddPaletteEditor(Grid table, string item)
    {
        var body = new StackPanel { Spacing = 6, Margin = new Thickness(6, 6, 6, 10) };
        body.Children.Add(Text($"{(item == "fireflies" ? "萤火虫" : "击中火花")}颜色 · 从暗部到高光，可逐色调整"));
        var colors = Actions();
        var draft = _paletteDrafts[item];
        for (int i = 0; i < draft.Length; i++)
        {
            int index = i;
            var cell = new StackPanel { Spacing = 4, Width = 108 };
            var input = new TextBox { Text = draft[index], MaxLength = 7, FontSize = 12, MinWidth = 0 };
            AutomationProperties.SetName(input, $"{item} 颜色 {index + 1}");
            var swatch = new Button { Content = $"颜色 {index + 1}", HorizontalAlignment = HorizontalAlignment.Stretch, MinHeight = 28, FontSize = 12 };
            TryPaletteColor(draft[index], out var initial);
            swatch.Background = new SolidColorBrush(initial);
            swatch.Foreground = new SolidColorBrush(initial.R * .299 + initial.G * .587 + initial.B * .114 > 150
                ? Windows.UI.Color.FromArgb(255, 0, 0, 0) : Windows.UI.Color.FromArgb(255, 255, 255, 255));
            swatch.Click += (_, _) =>
            {
                TryPaletteColor(draft[index], out var selected);
                var picker = new ColorPicker { Color = selected, IsAlphaEnabled = false, IsAlphaSliderVisible = false,
                    IsAlphaTextInputVisible = false, IsColorSliderVisible = true, IsHexInputVisible = true, Width = 260 };
                picker.ColorChanged += (_, e) => input.Text = $"#{e.NewColor.R:x2}{e.NewColor.G:x2}{e.NewColor.B:x2}";
                var flyout = new Flyout { Content = picker }; flyout.ShowAt(swatch);
            };
            input.TextChanged += (_, _) =>
            {
                draft[index] = input.Text.Trim();
                if (TryPaletteColor(draft[index], out var value))
                {
                    swatch.Background = new SolidColorBrush(value);
                    swatch.Foreground = new SolidColorBrush(value.R * .299 + value.G * .587 + value.B * .114 > 150
                        ? Windows.UI.Color.FromArgb(255, 0, 0, 0) : Windows.UI.Color.FromArgb(255, 255, 255, 255));
                }
            };
            cell.Children.Add(swatch); cell.Children.Add(input); colors.Children.Add(cell);
        }
        body.Children.Add(colors);
        string session = _editor.Session;
        var buttons = Actions();
        buttons.Children.Add(Action("保存颜色", () =>
        {
            if (draft.Any(color => !TryPaletteColor(color, out _))) { _status.Text = "颜色需要使用 #RRGGBB 格式。"; return; }
            Send("configure_effect", new JsonObject { ["item"] = item,
                ["palette"] = new JsonArray(draft.Select(color => (JsonNode?)JsonValue.Create(color.ToLowerInvariant())).ToArray()) }, session);
        }));
        buttons.Children.Add(Action("恢复默认", () =>
        {
            _paletteDrafts[item] = [.. EffectPaletteDefaults[item]];
            Send("configure_effect", new JsonObject { ["item"] = item, ["palette"] = new JsonArray() }, session);
            Render();
        }));
        buttons.Children.Add(Action("收起", () => { _paletteItem = ""; Render(); }));
        body.Children.Add(buttons);
        int row = table.RowDefinitions.Count;
        table.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        Grid.SetRow(body, row); Grid.SetColumnSpan(body, table.ColumnDefinitions.Count); table.Children.Add(body);
    }
}
