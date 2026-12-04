using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace DeskBox.Tests;

public sealed class AotRetailIsolationContractTests
{
    private const string HarnessGuard =
        "#if DESKBOX_NATIVE_AOT && DESKBOX_AOT_SMOKE_HARNESS";

    [Fact]
    public void RetailCompile_DefaultsSmokeHarnessOffAndExcludesOnlyHarnessSources()
    {
        XDocument project = XDocument.Load(
            TestPaths.FromRepository("src/DeskBox/DeskBox.csproj"));

        XElement defaultProperty = Assert.Single(
            project.Descendants("DeskBoxAotSmokeHarness")
                .Where(element => (string?)element.Attribute("Condition") ==
                    "'$(DeskBoxAotSmokeHarness)' == ''"));
        Assert.Equal("false", defaultProperty.Value);

        XElement harnessConstants = Assert.Single(
            project.Descendants("PropertyGroup")
                .Where(element => (string?)element.Attribute("Condition") ==
                    "'$(PublishAot)' == 'true' and '$(DeskBoxAotSmokeHarness)' == 'true'"));
        Assert.Contains(
            "DESKBOX_AOT_SMOKE_HARNESS",
            harnessConstants.Element("DefineConstants")?.Value,
            StringComparison.Ordinal);

        XElement retailExclusions = Assert.Single(
            project.Descendants("ItemGroup")
                .Where(element => (string?)element.Attribute("Condition") ==
                    "'$(DeskBoxAotSmokeHarness)' != 'true'"));
        string[] removedPatterns = retailExclusions.Elements("Compile")
            .Select(element => (string?)element.Attribute("Remove"))
            .OfType<string>()
            .ToArray();
        Assert.Equal(
            ["**\\*.Aot*Smoke.cs", "Services\\Aot*Fixture.cs"],
            removedPatterns);

        string sourceRoot = TestPaths.FromRepository("src/DeskBox");
        string[] harnessSources = Directory
            .EnumerateFiles(sourceRoot, "*.cs", SearchOption.AllDirectories)
            .Where(IsSmokeHarnessSource)
            .ToArray();
        Assert.Equal(61, harnessSources.Length);
        Assert.DoesNotContain(
            harnessSources,
            path => path.EndsWith(".AotBindableProperties.cs", StringComparison.Ordinal));
    }

    [Fact]
    public void ProductHooks_RequireBothNativeAotAndExplicitSmokeHarness()
    {
        foreach (string relativePath in new[]
                 {
                     "src/DeskBox/App.xaml.cs",
                     "src/DeskBox/Helpers/NativeDropTarget.cs",
                     "src/DeskBox/Helpers/ShellContextMenuHelper.cs",
                     "src/DeskBox/Services/FileService.cs",
                     "src/DeskBox/Services/LocalizationService.cs",
                     "src/DeskBox/Services/OrganizerService.cs",
                     "src/DeskBox/Services/WeatherWidgetContentProvider.cs"
                 })
        {
            string source = File.ReadAllText(TestPaths.FromRepository(relativePath));
            Assert.Contains(HarnessGuard, source, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void AuditStoreAndDirectDistribution_UseExplicitOppositeHarnessProfiles()
    {
        string x64Audit = Read("scripts/publish-aot-audit.ps1");
        string arm64Audit = Read("scripts/publish-arm64-aot-static-audit.ps1");
        string storeBuild = Read("scripts/build-store-msix.ps1");
        string retailPublish = Read("scripts/publish-aot-retail.ps1");
        string distribution = Read("scripts/build-stage-7c1-distribution.ps1");

        Assert.Equal(
            2,
            Regex.Matches(x64Audit, "-p:DeskBoxAotSmokeHarness=true").Count);
        Assert.Contains("-p:DeskBoxAotSmokeHarness=true", arm64Audit, StringComparison.Ordinal);
        Assert.Contains("smokeHarnessEnabled = $true", x64Audit, StringComparison.Ordinal);
        Assert.Contains("smokeHarnessEnabled = $true", arm64Audit, StringComparison.Ordinal);

        Assert.Contains("-p:DeskBoxAotSmokeHarness=false", storeBuild, StringComparison.Ordinal);
        Assert.Contains("-p:DeskBoxAotSmokeHarness=false", retailPublish, StringComparison.Ordinal);
        Assert.Contains("-p:SelfContained=true", retailPublish, StringComparison.Ordinal);
        Assert.Contains("-p:WindowsAppSDKSelfContained=true", retailPublish, StringComparison.Ordinal);
        Assert.Contains("productProfile = \"retail\"", retailPublish, StringComparison.Ordinal);
        Assert.Contains("deploymentProfile = \"full\"", retailPublish, StringComparison.Ordinal);
        Assert.Contains("installManifestFileCount", retailPublish, StringComparison.Ordinal);
        Assert.Contains("smokeHarnessEnabled = $false", retailPublish, StringComparison.Ordinal);
        Assert.Contains("smokeHarnessBinaryMatches", retailPublish, StringComparison.Ordinal);
        Assert.Contains(
            "$ascii.IndexOf($_, [System.StringComparison]::Ordinal) -ge 0",
            retailPublish,
            StringComparison.Ordinal);
        Assert.DoesNotContain(
            "$ascii.Contains($_, [System.StringComparison]::Ordinal)",
            retailPublish,
            StringComparison.Ordinal);
        Assert.Contains(
            "$retailPublishArguments = @{",
            distribution,
            StringComparison.Ordinal);
        Assert.Contains(
            "Platform = $Platform",
            distribution,
            StringComparison.Ordinal);
        Assert.Contains(
            "build-bundled-runtime-installer.ps1",
            distribution,
            StringComparison.Ordinal);
        string installerBuilder = Read("scripts/build-bundled-runtime-installer.ps1");
        Assert.Contains("\"/DDeskBoxBundledRuntime=1\"", installerBuilder, StringComparison.Ordinal);
        Assert.Contains("/DDeskBoxWebView2Installer=", installerBuilder, StringComparison.Ordinal);
        Assert.DoesNotContain(
            "$retailPublishArguments = @(\"-Platform\", $Platform)",
            distribution,
            StringComparison.Ordinal);

        int retainedAudit = distribution.IndexOf(
            "& $directAuditScript @directAuditArguments",
            StringComparison.Ordinal);
        int retail = distribution.IndexOf(
            "& $retailPublishScript @retailPublishArguments",
            StringComparison.Ordinal);
        Assert.InRange(retainedAudit, 0, retail - 1);
        Assert.Contains("direct-aot-retail-summary.json", distribution, StringComparison.Ordinal);
        Assert.Contains("smokeHarnessEnabled = $false", distribution, StringComparison.Ordinal);
    }

    [Fact]
    public void DirectDistribution_AllowsPrivateHelperRuntimesButRejectsThemElsewhere()
    {
        string distribution = Read("scripts/build-stage-7c1-distribution.ps1");

        foreach (string required in new[]
                 {
                     "TemperatureProbe/DeskBox.TemperatureProbe.exe",
                     "TemperatureProbe/LibreHardwareMonitorLib.dll",
                     "TemperatureProbe/coreclr.dll",
                     "TemperatureProbe/clrjit.dll",
                     "TemperatureProbe/hostfxr.dll",
                     "TemperatureProbe/hostpolicy.dll"
                 })
        {
            Assert.Contains($"\"{required}\"", distribution, StringComparison.Ordinal);
        }

        Assert.Contains(
            "'^(?!(?:TemperatureProbe|MoYuHost)/)(?:[^/]+/)*(?:coreclr|clrjit|hostfxr|hostpolicy)\\.dll$'",
            distribution,
            StringComparison.Ordinal);
        const string forbiddenRuntime = @"^(?!(?:TemperatureProbe|MoYuHost)/)(?:[^/]+/)*(?:coreclr|clrjit|hostfxr|hostpolicy)\.dll$";
        Assert.False(Regex.IsMatch("MoYuHost/coreclr.dll", forbiddenRuntime));
        Assert.False(Regex.IsMatch("TemperatureProbe/hostfxr.dll", forbiddenRuntime));
        Assert.True(Regex.IsMatch("coreclr.dll", forbiddenRuntime));
        Assert.True(Regex.IsMatch("OtherHost/hostfxr.dll", forbiddenRuntime));
    }

    [Fact]
    public void StoreAudit_RequiresSelfContainedProbeButRejectsRuntimeFilesElsewhere()
    {
        string audit = Read("scripts/audit-store-native-aot-package.ps1");
        string project = Read("src/DeskBox/DeskBox.csproj");

        foreach (string required in new[]
                 {
                     "TemperatureProbe/DeskBox.TemperatureProbe.exe",
                     "TemperatureProbe/LibreHardwareMonitorLib.dll",
                     "TemperatureProbe/coreclr.dll",
                     "TemperatureProbe/clrjit.dll",
                     "TemperatureProbe/hostfxr.dll",
                     "TemperatureProbe/hostpolicy.dll"
                 })
        {
            Assert.Contains($"\"{required}\"", audit, StringComparison.Ordinal);
        }

        Assert.Contains(
            "'^(?!TemperatureProbe/)(?:[^/]+/)*(?:coreclr|clrjit|hostfxr|hostpolicy)\\.dll$'",
            audit,
            StringComparison.Ordinal);
        Assert.Contains(
            "SelfContained=true;UseAppHost=true;PublishAot=false;PublishDir=",
            project,
            StringComparison.Ordinal);
    }

    private static bool IsSmokeHarnessSource(string path)
    {
        string fileName = Path.GetFileName(path);
        bool smokePartial =
            fileName.Contains(".Aot", StringComparison.Ordinal) &&
            fileName.EndsWith("Smoke.cs", StringComparison.Ordinal);
        bool fixture =
            fileName.StartsWith("Aot", StringComparison.Ordinal) &&
            fileName.EndsWith("Fixture.cs", StringComparison.Ordinal) &&
            string.Equals(
                Path.GetFileName(Path.GetDirectoryName(path)),
                "Services",
                StringComparison.Ordinal);
        return smokePartial || fixture;
    }

    private static string Read(string relativePath) =>
        File.ReadAllText(TestPaths.FromRepository(relativePath));
}
