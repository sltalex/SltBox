using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DeskBox.Core.Persistence;

internal static partial class SevenPawsAppearanceStore
{
    internal static readonly object Gate = new();
    internal static readonly JsonObject Schema = Load("appearance-schema.json").AsObject();
    internal static readonly JsonArray Presets = Load("kurocat-presets.json").AsArray();
    private static JsonNode Load(string file)
    {
        using var stream = typeof(SevenPawsAppearanceStore).Assembly.GetManifestResourceStream("DeskBox.Assets.SevenPaws." + file)
            ?? throw new InvalidOperationException("缺少小猫外观资源。");
        return JsonNode.Parse(stream)!;
    }
    [GeneratedRegex("^#[a-fA-F0-9]{6}$", RegexOptions.CultureInvariant)]
    private static partial Regex HexColor();
    [GeneratedRegex("^[a-z0-9_-]{1,32}$", RegexOptions.CultureInvariant)]
    private static partial Regex CatId();
    internal static JsonObject Read(string root)
    {
        lock (Gate)
        {
            Directory.CreateDirectory(root);
            return new JsonObject
            {
                ["settings"] = File.Exists(Path.Combine(root, "settings.json")) ? JsonNode.Parse(File.ReadAllText(Path.Combine(root, "settings.json"))) : new JsonObject(),
                ["cats"] = File.Exists(Path.Combine(root, "cats.json")) ? JsonNode.Parse(File.ReadAllText(Path.Combine(root, "cats.json"))) : new JsonArray()
            };
        }
    }
    internal static JsonObject Normalize(JsonObject source)
    {
        var cat = source.DeepClone().AsObject();
        string id = cat["id"]?.GetValue<string>() ?? "";
        if (!CatId().IsMatch(id)) throw new InvalidOperationException("猫咪编号无效。");
        cat["eye2"] ??= cat["eye"]?.DeepClone();
        string name = cat["name"]?.GetValue<string>().Trim() ?? "";
        if (name.Length is < 1 or > 16) throw new InvalidOperationException("外观名字需要 1–16 个字。");
        cat["name"] = name;
        foreach (string key in new[] { "fur", "patch", "accent", "eye", "eye2" })
            if (!HexColor().IsMatch(cat[key]?.GetValue<string>() ?? "")) throw new InvalidOperationException("请输入 #RRGGBB 格式的颜色。");
        if (cat["pattern"]?.GetValue<string>() is not ("solid" or "bicolor" or "tabby" or "calico")) throw new InvalidOperationException("花纹无效。");
        if (cat["spots"] is not JsonArray spots || spots.Count > 24) throw new InvalidOperationException("最多保留 24 笔旧斑点；新外观最多显示 16 笔。");
        foreach (var node in spots)
        {
            if (node is not JsonObject spot) throw new InvalidOperationException("斑点无效。");
            if (spot["part"]?.GetValue<string>() is not ("head" or "body") || !HexColor().IsMatch(spot["color"]?.GetValue<string>() ?? "")) throw new InvalidOperationException("斑点无效。");
            foreach (var (key, lo, hi) in new[] { ("x", 0d, 1d), ("y", 0d, 1d), ("rx", .005, .6), ("ry", .005, .6), ("rotation", 0d, 360d), ("opacity", 0d, 1d) })
                if (spot[key] is not JsonValue value || !value.TryGetValue<double>(out var n) || !double.IsFinite(n) || n < lo || n > hi) throw new InvalidOperationException("斑点参数无效。");
        }
        if (cat["kuro"] is not null && cat["kuro"] is not JsonObject) throw new InvalidOperationException("外观参数无效。");
        if (cat["kuro"] is JsonObject kuro)
        {
            if (kuro["version"] is not JsonValue version || !version.TryGetValue<int>(out var versionNumber) || versionNumber != 1) throw new InvalidOperationException("不支持的外观版本。");
            var clean = new JsonObject { ["version"] = 1 };
            foreach (var (key, value) in kuro)
            {
                if (key == "version") continue;
                if (Schema[key] is not JsonObject rule || value is null) throw new InvalidOperationException("外观参数无效：" + key);
                bool valid = rule["kind"]!.GetValue<string>() switch
                {
                    "color" => value is JsonValue c && c.TryGetValue<string>(out var color) && HexColor().IsMatch(color),
                    "bool" => value is JsonValue b && b.TryGetValue<bool>(out _),
                    "enum" => rule["values"]!.AsArray().Any(v => JsonNode.DeepEquals(v, value)),
                    "number" => value is JsonValue v && v.TryGetValue<double>(out var n) && double.IsFinite(n) && n >= rule["min"]!.GetValue<double>() && n <= rule["max"]!.GetValue<double>(),
                    _ => false
                };
                if (!valid) throw new InvalidOperationException("外观参数无效：" + key);
                clean[key] = value.DeepClone();
            }
            cat["kuro"] = clean;
        }
        if (cat["plaza"] is JsonNode plaza &&
            (plaza is not JsonObject || System.Text.Encoding.UTF8.GetByteCount(plaza.ToJsonString()) > 4 * 1024 * 1024))
            throw new InvalidOperationException("广场外观数据无效或过大。");
        return cat;
    }
    internal static JsonObject Create(string preset, JsonArray cats)
    {
        if (cats.Count >= 16) throw new InvalidOperationException("最多保存 16 只我的猫。");
        var skin = Presets.OfType<JsonObject>().FirstOrDefault(p => p["id"]?.GetValue<string>() == preset) ?? Presets[0]!.AsObject();
        return new JsonObject
        {
            ["id"] = "my-" + Guid.NewGuid().ToString("N")[..20], ["name"] = "我的" + skin["name"]!.GetValue<string>(),
            ["fur"] = skin["furColor"]!.DeepClone(), ["patch"] = skin["bellyBibColor"]?.DeepClone() ?? JsonValue.Create("#f8f6ef"),
            ["accent"] = skin["stripeColor"]?.DeepClone() ?? JsonValue.Create("#805a42"), ["eye"] = skin["eyeColorTop"]!.DeepClone(),
            ["eye2"] = skin["eyeColorTop"]!.DeepClone(), ["pattern"] = "bicolor", ["spots"] = new JsonArray(),
            ["kuro"] = new JsonObject { ["version"] = 1, ["preset"] = skin["id"]!.DeepClone(), ["collar"] = "red", ["headphones"] = false }
        };
    }
    internal static void Save(string root, JsonObject cat, bool activate)
    {
        lock (Gate)
        {
            cat = Normalize(cat);
            var data = Read(root); var cats = data["cats"]!.AsArray(); var settings = data["settings"]!.AsObject();
            int index = cats.Select((c, i) => (c, i)).Where(pair => pair.c?["id"]?.GetValue<string>() == cat["id"]!.GetValue<string>()).Select(pair => pair.i).DefaultIfEmpty(-1).First();
            if (index < 0) { if (cats.Count >= 16) throw new InvalidOperationException("最多保存 16 只我的猫。"); cats.Add((JsonNode)cat); } else cats[index] = cat;
            SevenPawsFileStore.AtomicWrite(Path.Combine(root, "cats.json"), cats.ToJsonString());
            if (activate) { settings["coat"] = cat["id"]!.DeepClone(); SevenPawsFileStore.AtomicWrite(Path.Combine(root, "settings.json"), settings.ToJsonString()); }
        }
    }
    internal static void Delete(string root, string id)
    {
        lock (Gate)
        {
            var data = Read(root); var cats = data["cats"]!.AsArray(); var settings = data["settings"]!.AsObject();
            if (cats.FirstOrDefault(c => c?["id"]?.GetValue<string>() == id) is not JsonNode cat) return;
            // Write the fallback first so the runtime never adopts a removed active ID.
            if (settings["coat"]?.GetValue<string>() == id) { settings["coat"] = "tuxedo"; SevenPawsFileStore.AtomicWrite(Path.Combine(root, "settings.json"), settings.ToJsonString()); }
            cats.Remove(cat); SevenPawsFileStore.AtomicWrite(Path.Combine(root, "cats.json"), cats.ToJsonString());
        }
    }
}
