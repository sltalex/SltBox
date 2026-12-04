using System.Text.Json;
using System.Text.Json.Nodes;
using DeskBox.Core.Persistence;

namespace DeskBox.Tests;

public sealed class SevenPawsSettingsMigrationTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "sevenpaws-topmost-" + Guid.NewGuid().ToString("N"));

    [Fact]
    public void FreshSettingsStartWithoutTopmost()
    {
        SevenPawsFileStore.PrepareDesktopSettings(_root);
        var saved = Read(_root);
        Assert.False(saved["alwaysOnTop"]!.GetValue<bool>());
        Assert.False(saved["showTrayIcon"]!.GetValue<bool>());
        Assert.Equal(0.6, saved["scale"]!.GetValue<double>());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void UpgradeResetsTopmostOnceAndPreservesOtherSettings(bool topmost)
    {
        Directory.CreateDirectory(_root);
        var original = JsonNode.Parse("""{"x":123,"y":456,"scale":0.35,"coat":"orange","custom":{"keep":true}}""")!.AsObject();
        original["alwaysOnTop"] = topmost;
        string path = Path.Combine(_root, "settings.json");
        File.WriteAllText(path, original.ToJsonString());
        SevenPawsFileStore.PrepareDesktopSettings(_root);
        original["alwaysOnTop"] = false;
        Assert.True(JsonNode.DeepEquals(original, Read(_root)));

        // The native settings serializer rewrites this file without preserving unknown fields.
        original["alwaysOnTop"] = true;
        string manuallyEnabled = original.ToJsonString();
        File.WriteAllText(path, manuallyEnabled);
        SevenPawsFileStore.PrepareDesktopSettings(_root);
        Assert.Equal(manuallyEnabled, File.ReadAllText(path));
    }

    [Fact]
    public void EachAccountAndGuestMigratesIndependently()
    {
        foreach (string profile in new[] { "desktop", "accounts/one", "accounts/two" })
        {
            string directory = Path.Combine(_root, profile);
            Directory.CreateDirectory(directory);
            File.WriteAllText(Path.Combine(directory, "settings.json"), "{\"alwaysOnTop\":true}");
        }
        SevenPawsFileStore.PrepareDesktopSettings(Path.Combine(_root, "accounts/one"));
        Assert.False(Read(Path.Combine(_root, "accounts/one"))["alwaysOnTop"]!.GetValue<bool>());
        Assert.True(Read(Path.Combine(_root, "accounts/two"))["alwaysOnTop"]!.GetValue<bool>());
        foreach (string profile in new[] { "desktop", "accounts/two" })
        {
            SevenPawsFileStore.PrepareDesktopSettings(Path.Combine(_root, profile));
            Assert.False(Read(Path.Combine(_root, profile))["alwaysOnTop"]!.GetValue<bool>());
        }
    }

    [Fact]
    public void InvalidSettingsArePreservedAndDoNotMarkMigrationComplete()
    {
        Directory.CreateDirectory(_root);
        string path = Path.Combine(_root, "settings.json");
        File.WriteAllText(path, "{");
        Assert.ThrowsAny<JsonException>(() => SevenPawsFileStore.PrepareDesktopSettings(_root));
        Assert.Equal("{", File.ReadAllText(path));
        Assert.Single(Directory.GetFiles(_root));
        File.WriteAllText(path, "{\"alwaysOnTop\":true}");
        SevenPawsFileStore.PrepareDesktopSettings(_root);
        Assert.False(Read(_root)["alwaysOnTop"]!.GetValue<bool>());
    }

    private static JsonObject Read(string root) => JsonNode.Parse(File.ReadAllText(Path.Combine(root, "settings.json")))!.AsObject();
    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); }
}
