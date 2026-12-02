#if DEBUG
using DeskBox.Core.Persistence;
using DeskBox.Models;
using DeskBox.Services;
using System.Text.Json.Nodes;

namespace DeskBox;

public partial class App
{
    private async Task RunDesktopMappingSmokeIfRequestedAsync()
    {
        string? phase = Environment.GetEnvironmentVariable("DESKBOX_DEV_MAPPING_SMOKE");
        if (phase is not ("Map" or "Resume")) return;
        var paths = DeskBoxDataPathService.Current;
        if (!paths.IsDevelopmentRoot || !Path.GetFileName(paths.RootPath).StartsWith("deskbox-mapping-ui-", StringComparison.Ordinal)) return;
        var result = new JsonObject { ["phase"] = phase, ["passed"] = false };
        try
        {
            string token = File.ReadAllText(Path.Combine(paths.RootPath, "fixture-token.txt")).Trim();
            if (!Guid.TryParseExact(token, "N", out _)) throw new InvalidOperationException("Invalid fixture token.");
            string file = Path.Combine(FileService.GetDesktopPaths().UserDesktop, $"DeskBoxMappingAcceptance-{token}.txt");
            if (File.ReadAllText(file) != token) throw new InvalidOperationException("Fixture changed.");
            var first = WidgetManager!.GetDesktopMappingSmokeWidget("mapping-ui-a");
            var second = WidgetManager.GetDesktopMappingSmokeWidget("mapping-ui-b");
            if (first is null || second is null) throw new InvalidOperationException("Fixture widgets unavailable.");
            await first.InitializeAsync(); await second.InitializeAsync();
            if (phase == "Map")
            {
                await first.ImportPathsAsync([file]);
                RequireMappingSmoke(first.Items.Any(item => item.Path == file), "mapping projected in real widget");
                RequireMappingSmoke(!await first.DesktopMappings.IsIconVisibleForSmokeAsync(file), "desktop icon hidden");
                var snapshot = new DesktopOrganizationScanner(new DesktopOrganizationClassifier()).CreateAutoOrganizationSnapshot(file);
                RequireMappingSmoke(snapshot.ExclusionReason == DesktopOrganizationExclusionReason.DesktopMapped, "auto organization exclusion");
                await second.ImportPathsAsync([file]);
                await first.RefreshFromConfigAsync();
                RequireMappingSmoke(!first.Items.Any(item => item.Path == file) && second.Items.Any(item => item.Path == file), "ownership transferred");
                int restored = await second.MoveItemsBackToDesktopAsync(second.Items.Where(item => item.Path == file));
                RequireMappingSmoke(restored == 1 && await second.DesktopMappings.IsIconVisibleForSmokeAsync(file), "restore command");
                await first.ImportPathsAsync([file]);
                RequireMappingSmoke(File.ReadAllText(file) == token && !Directory.EnumerateFileSystemEntries(first.MappedFolderPath!).Any(), "no physical transfer");
            }
            else
            {
                RequireMappingSmoke(first.Items.Any(item => item.Path == file), "restart projected persisted mapping");
                RequireMappingSmoke(!await first.DesktopMappings.IsIconVisibleForSmokeAsync(file), "restart hides icon");
                await first.MoveItemsBackToDesktopAsync(first.Items.Where(item => item.Path == file));
                RequireMappingSmoke(await first.DesktopMappings.IsIconVisibleForSmokeAsync(file), "final restore");
            }
            result["passed"] = true;
        }
        catch (Exception ex) { result["error"] = ex.ToString(); Log($"[DesktopMappingSmoke] {ex}"); }
        DesktopMappingFileStore.Write(Path.Combine(paths.RootPath, $"result-{phase}.json"), result.ToJsonString());
        await ShutdownApplicationAsync();
    }

    private static void RequireMappingSmoke(bool condition, string stage)
    {
        if (!condition) throw new InvalidOperationException(stage);
        Log($"[DesktopMappingSmoke] PASS {stage}");
    }
}
#endif
