using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace DeskBox.Core.Persistence;

/// <summary>One atomic envelope per identity. Recovery copies precede every snapshot replacement.</summary>
internal sealed class MoYuStateStore
{
    internal const int MaxBytes = 2 * 1024 * 1024;
    internal string DirectoryPath { get; }
    internal string StatePath => Path.Combine(DirectoryPath, "state.json");
    internal MoYuStateStore(string root, string? account)
    {
        string identity = account is null ? "guest" : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(account)));
        DirectoryPath = Path.Combine(root, identity);
        Directory.CreateDirectory(DirectoryPath);
    }

    internal JsonObject? Read()
    {
        if (!File.Exists(StatePath)) return null;
        var value = JsonNode.Parse(File.ReadAllText(StatePath))!.AsObject();
        Validate(value["state"]!.AsObject());
        return value;
    }

    internal void Write(JsonObject envelope, bool replacing)
    {
        Validate(envelope["state"]!.AsObject());
        if (replacing && File.Exists(StatePath))
        {
            string recovery = Path.Combine(DirectoryPath, "recovery");
            Directory.CreateDirectory(recovery);
            AtomicWrite(Path.Combine(recovery, $"{DateTime.UtcNow:yyyyMMddHHmmssfffffff}-{Guid.NewGuid():N}.json"), File.ReadAllText(StatePath));
            foreach (string old in Directory.GetFiles(recovery, "*.json").OrderDescending().Skip(20)) File.Delete(old);
        }
        AtomicWrite(StatePath, envelope.ToJsonString());
    }

    internal static void AtomicWrite(string path, string json)
    {
        string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                stream.Write(bytes);
                stream.Flush(true);
            }
            File.Move(temp, path, overwrite: true);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    internal static void Validate(JsonObject state)
    {
        if (Encoding.UTF8.GetByteCount(state.ToJsonString()) > MaxBytes || state["schema"]?.GetValue<int>() != 1)
            throw new InvalidDataException("池塘存档版本或大小无效。");
        var pond = state["pond"]?.AsObject() ?? throw new InvalidDataException("缺少池塘。");
        var fish = pond["fish"]?.AsArray() ?? throw new InvalidDataException("缺少锦鲤。");
        if (fish.Count is < 1 or > 60) throw new InvalidDataException("池塘需要 1–60 尾锦鲤。");
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (JsonNode? item in fish)
        {
            var f = item?.AsObject() ?? throw new InvalidDataException("锦鲤无效。");
            string id = f["id"]?.GetValue<string>() ?? "";
            string name = f["name"]?.GetValue<string>() ?? "";
            if (id.Length is < 1 or > 80 || name.Length is < 1 or > 12 || !ids.Add(id)) throw new InvalidDataException("锦鲤名字或编号无效。");
            Number(f, "palette", 0, 6); Number(f, "size", .45, 1); Number(f, "baseSize", .45, 1);
            Number(f, "eaten", 0, 9999999); Number(f, "growthBase", 0, 9999999);
            if (f["marks"] is not JsonArray marks || marks.Count > 400) throw new InvalidDataException("手绘笔触超出上限。");
            foreach (var m in marks)
            {
                var mark = m!.AsObject();
                Number(mark, "x", -32, 32); Number(mark, "y", -16, 16); Number(mark, "r", 1, 8);
                string color = mark["color"]?.GetValue<string>() ?? "";
                if (color.Length != 7 || color[0] != '#' || !color[1..].All(Uri.IsHexDigit)) throw new InvalidDataException("笔触颜色无效。");
            }
        }
        if (pond["settings"] is not JsonObject settings || settings.Count > 64) throw new InvalidDataException("池塘设置无效。");
        if (settings["location"] is JsonObject location)
        {
            if ((location["name"]?.GetValue<string>()?.Length ?? 0) > 80) throw new InvalidDataException("城市名称无效。");
            Number(location, "latitude", -90, 90); Number(location, "longitude", -180, 180);
        }
        if (pond["daily"] is JsonObject daily) Number(daily, "count", 0, 999999);
        if (state["memorial"] is not JsonArray memorial || memorial.Count > 50) throw new InvalidDataException("放生纪念超出上限。");
    }

    private static void Number(JsonObject value, string key, double min, double max)
    {
        if (value[key] is not JsonValue scalar) throw new InvalidDataException($"缺少 {key}。");
        double number = scalar.TryGetValue<double>(out double real) ? real
            : scalar.TryGetValue<int>(out int integer) ? integer
            : scalar.TryGetValue<long>(out long wide) ? wide
            : throw new InvalidDataException($"{key} 不是数值。");
        if (!double.IsFinite(number) || number < min || number > max) throw new InvalidDataException($"{key} 超出范围。");
    }
}
