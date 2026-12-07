namespace DeskBox.Tests;

public sealed class WindowsAppRuntimeInsightsPayloadContractTests
{
    [Fact]
    public void RetailPublish_ExtractsInsightsOnlyForExplicitOfflineMode()
    {
        string script = File.ReadAllText(
            TestPaths.FromRepository("scripts/publish-aot-retail.ps1"));
        string distributionScript = File.ReadAllText(
            TestPaths.FromRepository("scripts/build-stage-7c1-distribution.ps1"));

        foreach (string token in new[]
                 {
                     "Copy-WindowsAppRuntimeInsightsResource",
                     "obj\\DeskBox\\project.assets.json",
                     "Microsoft.WindowsAppSDK.Runtime/*",
                     "tools/MSIX/win10-$NativePlatform/Microsoft.WindowsAppRuntime.2.msix",
                     "Microsoft.WindowsAppRuntime.Insights.Resource.dll",
                     "[System.IO.Compression.ZipFile]::OpenRead",
                     "windowsAppRuntimeInsightsResource = $windowsAppRuntimeInsightsResource"
                 })
        {
            Assert.Contains(token, script, StringComparison.Ordinal);
        }

        Assert.True(
            script.Split("Microsoft.WindowsAppRuntime.Insights.Resource.dll").Length - 1 >= 3,
            "The retail script must extract, require, and architecture-check the resource DLL.");

        Assert.Contains("if ($OfflineRuntime) {", script, StringComparison.Ordinal);
        Assert.Contains("$windowsAppRuntimeInsightsResource = $null", script, StringComparison.Ordinal);
        Assert.Contains("if (!$OfflineRuntime -and $fileName", script, StringComparison.Ordinal);
        Assert.Contains("$directRetailSummary.dependencyMode -ne \"online\"", distributionScript, StringComparison.Ordinal);
        Assert.DoesNotContain("$windowsAppRuntimeInsightsMachine = Get-PeMachine", distributionScript, StringComparison.Ordinal);
        string onlineAudit = File.ReadAllText(TestPaths.FromRepository("scripts/audit-online-runtime-payload.ps1"));
        Assert.Contains("Microsoft\\.WindowsAppRuntime", onlineAudit, StringComparison.Ordinal);
        Assert.Contains("Online payload embeds forbidden runtime/debug files", onlineAudit, StringComparison.Ordinal);
    }
}
