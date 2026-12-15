using System.Text.Json.Nodes;
using DeskBox.Core.Persistence;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class SevenPawsAppearanceTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "box-cat-" + Guid.NewGuid().ToString("N"));
    public SevenPawsAppearanceTests() => Directory.CreateDirectory(_root);
    public void Dispose() => Directory.Delete(_root, true);

    [Fact]
    public void MultipleCatsKeepSeparateNamesColorsAndSelectionAcrossReads()
    {
        var first = SevenPawsAppearanceStore.Create("black", new());
        first["name"] = "小墨"; first["kuro"]!["furColor"] = "#553388";
        SevenPawsAppearanceStore.Save(_root, first, true);
        var second = SevenPawsAppearanceStore.Create("ragdoll", new());
        second["name"] = "小雪";
        Assert.NotEqual(first["id"]!.ToString(), second["id"]!.ToString());
        SevenPawsAppearanceStore.Save(_root, second, true);
        var saved = SevenPawsAppearanceStore.Read(_root);
        Assert.Equal(2, saved["cats"]!.AsArray().Count);
        Assert.Equal(second["id"]!.ToString(), saved["settings"]!["coat"]!.ToString());
        Assert.Equal("#553388", saved["cats"]![0]!["kuro"]!["furColor"]!.ToString());
        SevenPawsAppearanceStore.Save(_root, first, true);
        SevenPawsAppearanceStore.Delete(_root, second["id"]!.ToString());
        Assert.Equal(first["id"]!.ToString(), SevenPawsAppearanceStore.Read(_root)["settings"]!["coat"]!.ToString());
        SevenPawsAppearanceStore.Delete(_root, first["id"]!.ToString());
        Assert.Equal("tuxedo", SevenPawsAppearanceStore.Read(_root)["settings"]!["coat"]!.ToString());
    }

    [Fact]
    public void LegacySpotsAndMissingSecondEyeSurviveAnEdit()
    {
        var cat = SevenPawsAppearanceStore.Create("calico", new());
        cat.Remove("kuro"); cat.Remove("eye2");
        var spots = cat["spots"]!.AsArray();
        for (int i = 0; i < 24; i++) spots.Add(JsonNode.Parse("""{"part":"head","x":0.5,"y":0.4,"rx":0.05,"ry":0.06,"rotation":10,"opacity":0.8,"color":"#ffeeaa"}"""));
        SevenPawsAppearanceStore.Save(_root, cat, true);
        var saved = SevenPawsAppearanceStore.Read(_root)["cats"]![0]!;
        Assert.Equal(24, saved["spots"]!.AsArray().Count);
        Assert.Equal(saved["eye"]!.ToString(), saved["eye2"]!.ToString());
        Assert.Null(saved["kuro"]);
        cat["spots"]!.AsArray().Add(null);
        Assert.Throws<InvalidOperationException>(() => SevenPawsAppearanceStore.Save(_root, cat, true));
    }

    [Fact]
    public void CatLimitAndInvalidAppearanceDoNotOverwriteDisk()
    {
        for (int i = 0; i < 16; i++) SevenPawsAppearanceStore.Save(_root, SevenPawsAppearanceStore.Create("black", new()), false);
        var before = File.ReadAllText(Path.Combine(_root, "cats.json"));
        Assert.Throws<InvalidOperationException>(() => SevenPawsAppearanceStore.Save(_root, SevenPawsAppearanceStore.Create("black", new()), true));
        var cat = SevenPawsAppearanceStore.Read(_root)["cats"]![0]!.AsObject();
        cat["kuro"]!["headWidth"] = 100;
        Assert.Throws<InvalidOperationException>(() => SevenPawsAppearanceStore.Save(_root, cat, true));
        Assert.Equal(before, File.ReadAllText(Path.Combine(_root, "cats.json")));
    }

    [Fact]
    public void SyncReplacementCannotDiscardEditsMadeDuringRequest()
    {
        var cat = SevenPawsAppearanceStore.Create("black", new());
        SevenPawsAppearanceStore.Save(_root, cat, true);
        string oldHash = SevenPawsDesktopService.OutfitHash(SevenPawsDesktopService.ReadOutfit(_root));
        cat["name"] = "请求期间的新名字";
        SevenPawsAppearanceStore.Save(_root, cat, true);
        var remote = new JsonObject { ["coat"] = "orange", ["cats"] = new JsonArray() };
        Assert.False(SevenPawsDesktopService.TryApplyOutfit(_root, remote, oldHash, true));
        var current = SevenPawsDesktopService.ReadOutfit(_root);
        Assert.True(SevenPawsDesktopService.HasKuroAppearance(current));
        Assert.True(SevenPawsDesktopService.TryApplyOutfit(_root, remote, SevenPawsDesktopService.OutfitHash(current), true));
        var backup = Directory.GetFiles(_root, "outfit-conflict-*.json").Single();
        Assert.Equal("请求期间的新名字", JsonNode.Parse(File.ReadAllText(backup))!["cats"]![0]!["name"]!.ToString());
    }

    [Fact]
    public void NewAppearanceStaysLocalUntilServerAcceptsIt()
    {
        var cat = SevenPawsAppearanceStore.Create("black", new());
        var oldServer = JsonNode.Parse("""{"capabilities":{"kuro_appearance_v1":true}}""")!.AsObject();
        var newServer = JsonNode.Parse("""{"capabilities":{"kuro_appearance_v1":true,"kuro_appearance_521":true}}""")!.AsObject();
        SevenPawsAppearanceStore.Save(_root, cat, true);
        Assert.True(SevenPawsDesktopService.CanSyncOutfit(SevenPawsDesktopService.ReadOutfit(_root), oldServer));

        cat["kuro"]!["character"] = "naiwa";
        cat["kuro"]!["tailStyle"] = "plume";
        cat["kuro"]!["eyeCatchlightStyle"] = "star";
        SevenPawsAppearanceStore.Save(_root, cat, true);

        var saved = SevenPawsDesktopService.ReadOutfit(_root);
        Assert.False(SevenPawsDesktopService.CanSyncOutfit(saved, oldServer));
        Assert.True(SevenPawsDesktopService.CanSyncOutfit(saved, newServer));
        Assert.True(JsonNode.DeepEquals(cat["kuro"], saved["cats"]![0]!["kuro"]));
    }

    [Fact]
    public void PendingPlazaAppearanceUploadsOverStaleCloudDefaultWithExtendedServer()
    {
        var local = JsonNode.Parse("""{"coat":"local-cat","cats":[{"id":"local-cat","plaza":{}}],"desktop":{"keyboardLayout":"87"}}""")!.AsObject();
        local["cats"]![0]!["plaza"]!["customParts3D"] = new JsonObject { ["head"] = new string('a', 80_000) };
        var cloud = JsonNode.Parse("""{"coat":"tuxedo","cats":[]}""")!.AsObject();
        var legacy = JsonNode.Parse("""{"capabilities":{"kuro_character_type":true}}""")!.AsObject();
        var current = JsonNode.Parse("""{"capabilities":{"outfit_desktop_v1":true}}""")!.AsObject();

        Assert.False(SevenPawsDesktopService.CanSyncOutfit(local, legacy));
        Assert.True(SevenPawsDesktopService.CanSyncOutfit(local, current));
        Assert.True(SevenPawsDesktopService.ShouldUploadOutfit(local, cloud, null, null, 114, 9));
        cloud["coat"] = "black";
        Assert.False(SevenPawsDesktopService.ShouldUploadOutfit(local, cloud, null, null, 114, 9));
        Assert.True(SevenPawsDesktopService.ShouldUploadOutfit(local, cloud, null, SevenPawsDesktopService.OutfitHash(local), 114, 9));
        Assert.False(SevenPawsDesktopService.ShouldUploadOutfit(local, local, null, SevenPawsDesktopService.OutfitHash(local), 114, 9));
        var baseline = new JsonObject { ["revision"] = 113, ["hash"] = SevenPawsDesktopService.OutfitHash(cloud) };
        Assert.True(SevenPawsDesktopService.ShouldUploadOutfit(local, cloud, baseline, null, 114, 9));
        baseline["hash"] = SevenPawsDesktopService.OutfitHash(local);
        Assert.False(SevenPawsDesktopService.ShouldUploadOutfit(local, cloud, baseline, null, 114, 9));
    }

    [Fact]
    public void PlushFurUsesTheServerCapabilityAndSurvivesLocalSave()
    {
        var cat = SevenPawsAppearanceStore.Create("black", new());
        cat["kuro"]!["plushFur"] = true;
        SevenPawsAppearanceStore.Save(_root, cat, true);
        var saved = SevenPawsDesktopService.ReadOutfit(_root);
        var server = JsonNode.Parse("""{"capabilities":{"kuro_appearance_v1":true,"kuro_appearance_521":true,"kuro_plaza_parts":true}}""")!.AsObject();
        Assert.True(saved["cats"]![0]!["kuro"]!["plushFur"]!.GetValue<bool>());
        Assert.False(SevenPawsDesktopService.CanSyncOutfit(saved, server));
        server["capabilities"]!["kuro_plush_fur"] = true;
        Assert.True(SevenPawsDesktopService.CanSyncOutfit(saved, server));
    }

    [Theory]
    [InlineData("plushFurAmount", "0.72")]
    [InlineData("plushFurRadius", "0.075")]
    [InlineData("plushFurSilver", "0.85")]
    [InlineData("plushFurGhost", "0")]
    [InlineData("plushFurBelly", "0.65")]
    [InlineData("plushFurToeColor", "\"#967388\"")]
    public void OfficialPlushFurParametersRequireVersionSixAndSurviveLocalSave(string key, string json)
    {
        var cat = SevenPawsAppearanceStore.Create("black", new());
        cat["kuro"]![key] = JsonNode.Parse(json);
        SevenPawsAppearanceStore.Save(_root, cat, true);
        var saved = SevenPawsDesktopService.ReadOutfit(_root);
        Assert.True(JsonNode.DeepEquals(cat["kuro"]![key], saved["cats"]![0]!["kuro"]![key]));
        var server = JsonNode.Parse("""{"capabilities":{"kuro_appearance_v1":true,"kuro_appearance_521":true,"kuro_plush_fur":true}}""")!.AsObject();
        Assert.False(SevenPawsDesktopService.CanSyncOutfit(saved, server));
        server["capabilities"]!["kuro_plush_fur_config"] = true;
        Assert.True(SevenPawsDesktopService.CanSyncOutfit(saved, server));
    }

    [Fact]
    public void YuumiContourRequiresVersionSevenAndSurvivesLocalSave()
    {
        var cat = SevenPawsAppearanceStore.Create("black", new());
        cat["kuro"]!["faceShape"] = "yuumi";
        cat["kuro"]!["plushFurAmount"] = 0.72;
        SevenPawsAppearanceStore.Save(_root, cat, true);
        var saved = SevenPawsDesktopService.ReadOutfit(_root);
        Assert.Equal("yuumi", saved["cats"]![0]!["kuro"]!["faceShape"]!.GetValue<string>());
        var server = JsonNode.Parse("""{"capabilities":{"kuro_appearance_v1":true,"kuro_appearance_521":true,"kuro_plush_fur_config":true}}""")!.AsObject();
        Assert.False(SevenPawsDesktopService.CanSyncOutfit(saved, server));
        server["capabilities"]!["kuro_face_yuumi"] = true;
        Assert.True(SevenPawsDesktopService.CanSyncOutfit(saved, server));
        cat["kuro"]!["faceShape"] = "round";
        SevenPawsAppearanceStore.Save(_root, cat, true);
        server["capabilities"]!.AsObject().Remove("kuro_face_yuumi");
        Assert.True(SevenPawsDesktopService.CanSyncOutfit(SevenPawsDesktopService.ReadOutfit(_root), server));
    }

    [Theory]
    [InlineData("plushFurAmount", "1.01")]
    [InlineData("plushFurRadius", "0.076")]
    [InlineData("plushFurSilver", "-0.01")]
    [InlineData("plushFurGhost", "\"0.5\"")]
    [InlineData("plushFurBelly", "true")]
    [InlineData("plushFurToeColor", "\"red\"")]
    public void InvalidOfficialPlushFurParametersAreRejected(string key, string json)
    {
        var cat = SevenPawsAppearanceStore.Create("black", new());
        cat["kuro"]![key] = JsonNode.Parse(json);
        Assert.Throws<InvalidOperationException>(() => SevenPawsAppearanceStore.Save(_root, cat, true));
    }

    [Fact]
    public void CloudRoundtripKeepsExtensionAndHashIgnoresPropertyOrder()
    {
        var cat = SevenPawsAppearanceStore.Create("siamese", new());
        cat["kuro"]!["headphones"] = true;
        SevenPawsAppearanceStore.Save(_root, cat, true);
        var outfit = SevenPawsDesktopService.ReadOutfit(_root);
        var reordered = new JsonObject { ["cats"] = outfit["cats"]!.DeepClone(), ["coat"] = outfit["coat"]!.DeepClone() };
        Assert.Equal(SevenPawsDesktopService.OutfitHash(outfit), SevenPawsDesktopService.OutfitHash(reordered));
        SevenPawsDesktopService.ApplyOutfit(_root, outfit);
        Assert.True(SevenPawsAppearanceStore.Read(_root)["cats"]![0]!["kuro"]!["headphones"]!.GetValue<bool>());
    }
}
