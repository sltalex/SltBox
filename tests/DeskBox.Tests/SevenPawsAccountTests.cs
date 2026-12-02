using System.Text.Json.Nodes;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class SevenPawsAccountTests
{
    [Fact]
    public void VisitActivityOnlyPollsActiveSessionsForTheCurrentAccount()
    {
        JsonObject snapshot = JsonNode.Parse("""
            {"me":{"user_id":"host"},"sessions":[{"kind":"visit","status":"active","sender":"guest","recipient":"host","expires_at":110}]}
            """)!.AsObject();
        Assert.True(SevenPawsDesktopService.HasActiveVisit(snapshot, "host", 100));
        Assert.False(SevenPawsDesktopService.HasActiveVisit(snapshot, "host", 110));
        Assert.False(SevenPawsDesktopService.HasActiveVisit(snapshot, "other", 100));
        Assert.False(SevenPawsDesktopService.HasActiveVisit(snapshot, "host", double.NaN));
        snapshot["me"]!["user_id"] = "guest";
        Assert.True(SevenPawsDesktopService.HasActiveVisit(snapshot, "guest", 100));
        snapshot["sessions"]![0]!["kind"] = "focus";
        Assert.False(SevenPawsDesktopService.HasActiveVisit(snapshot, "guest", 100));
    }

    [Fact]
    public void VisitActivityRejectsExpiredForeignAndContentBearingFiles()
    {
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-activity-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            string path = Path.Combine(root, "input-activity.json");
            JsonObject record = JsonNode.Parse("""
                {"user_id":"host","updated_at":100,"activity":{"epoch":"0123456789abcdef0123456789abcdef","seq":3,"typing":8,"mouse":4}}
                """)!.AsObject();
            void Save() => File.WriteAllText(path, record.ToJsonString());
            Save();
            Assert.NotNull(SevenPawsDesktopService.ReadInputActivity(root, "host", 103));
            Assert.Null(SevenPawsDesktopService.ReadInputActivity(root, "host", 104));
            Assert.Null(SevenPawsDesktopService.ReadInputActivity(root, "host", 98));
            Assert.Null(SevenPawsDesktopService.ReadInputActivity(root, "other", 101));
            record["activity"]!["code"] = "KeyA"; Save();
            Assert.Null(SevenPawsDesktopService.ReadInputActivity(root, "host", 101));
            record["activity"]!.AsObject().Remove("code");
            record["activity"]!["typing"] = 9; Save();
            Assert.Null(SevenPawsDesktopService.ReadInputActivity(root, "host", 101));
            record["activity"]!["typing"] = 1;
            record["activity"]!["seq"] = -1; Save();
            Assert.Null(SevenPawsDesktopService.ReadInputActivity(root, "host", 101));
            File.WriteAllText(path, "{");
            Assert.Null(SevenPawsDesktopService.ReadInputActivity(root, "host", 101));
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    [Fact]
    public void PartiallyWrittenCatsCannotUploadAnEmptyAppearance()
    {
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            File.WriteAllText(Path.Combine(root, "cats.json"), "[{\"id\":");
            Assert.ThrowsAny<System.Text.Json.JsonException>(() => SevenPawsDesktopService.ReadOutfit(root));
        }
        finally { Directory.Delete(root, recursive: true); }
    }
    [Fact]
    public void CloudAppearancePreservesDevicePositionAndKeyLabels()
    {
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            File.WriteAllText(Path.Combine(root, "settings.json"), "{\"coat\":\"tuxedo\",\"x\":123,\"y\":456,\"scale\":0.35,\"showKeyLabels\":true,\"privacyMode\":false}");
            SevenPawsDesktopService.ApplyOutfit(root, new JsonObject { ["coat"] = "orange", ["cats"] = new JsonArray() });
            var saved = JsonNode.Parse(File.ReadAllText(Path.Combine(root, "settings.json")))!;
            Assert.Equal("orange", saved["coat"]!.GetValue<string>());
            Assert.Equal(123, saved["x"]!.GetValue<int>());
            Assert.Equal(456, saved["y"]!.GetValue<int>());
            Assert.Equal(0.35, saved["scale"]!.GetValue<double>());
            Assert.True(saved["showKeyLabels"]!.GetValue<bool>());
            Assert.False(saved["privacyMode"]!.GetValue<bool>());
            var outfit = SevenPawsDesktopService.ReadOutfit(root);
            Assert.Equal(new[] { "coat", "cats" }, outfit.Select(x => x.Key));
        }
        finally { Directory.Delete(root, recursive: true); }
    }
}
