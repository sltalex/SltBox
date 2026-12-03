using System.Diagnostics;
using System.Text.Json;

namespace DeskBox.Tests;

public sealed class BundledRuntimePayloadAuditTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "DeskBoxBundledRuntimeAudit", Guid.NewGuid().ToString("N"));

    [Fact]
    public async Task CompletePrivateRuntimePayload_PassesAndWritesEvidence()
    {
        CreatePayload();
        AuditResult result = await RunAuditAsync();

        Assert.True(result.ExitCode == 0, result.ToString());
        using JsonDocument evidence = JsonDocument.Parse(result.Output);
        Assert.True(evidence.RootElement.GetProperty("passed").GetBoolean());
        Assert.True(evidence.RootElement.GetProperty("installManifestComplete").GetBoolean());
        Assert.Equal(2, evidence.RootElement.GetProperty("hosts").GetArrayLength());
    }

    [Theory]
    [InlineData("MoYuHost/coreclr.dll")]
    [InlineData("MoYuHost/System.Windows.Forms.dll")]
    [InlineData("TemperatureProbe/hostfxr.dll")]
    [InlineData("Microsoft.WindowsAppRuntime.Insights.Resource.dll")]
    public async Task MissingRuntimeComponent_Fails(string relativePath)
    {
        CreatePayload();
        File.Delete(Path.Combine(_root, relativePath));

        AuditResult result = await RunAuditAsync();

        Assert.NotEqual(0, result.ExitCode);
        Assert.Contains(relativePath, result.Error, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("framework", "{\"name\":\"Microsoft.NETCore.App\",\"version\":\"10.0.0\"}")]
    [InlineData("frameworks", "[{\"name\":\"Microsoft.NETCore.App\",\"version\":\"10.0.0\"}]")]
    public async Task FrameworkDependentMoYuHost_FailsEvenWhenRuntimeDllsArePresent(string propertyName, string propertyValue)
    {
        CreatePayload();
        WriteFile("MoYuHost/DeskBox.MoYuHost.runtimeconfig.json", $"{{\"runtimeOptions\":{{\"{propertyName}\":{propertyValue}}}}}");

        AuditResult result = await RunAuditAsync();

        Assert.NotEqual(0, result.ExitCode);
        Assert.Contains("requests a system runtime", result.Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task HostWithoutWindowsDesktopFramework_Fails()
    {
        CreatePayload();
        WriteRuntimeConfig("MoYuHost", "DeskBox.MoYuHost", ["Microsoft.NETCore.App"]);

        AuditResult result = await RunAuditAsync();

        Assert.NotEqual(0, result.ExitCode);
        Assert.Contains("Microsoft.WindowsDesktop.App", result.Error, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("DeskBox.runtimeconfig.json")]
    [InlineData("DeskBox.Updater.dll")]
    [InlineData("coreclr.dll")]
    public async Task ManagedMainOrUpdaterPayload_Fails(string relativePath)
    {
        CreatePayload();
        WriteFile(relativePath);

        AuditResult result = await RunAuditAsync();

        Assert.NotEqual(0, result.ExitCode);
        Assert.Contains("forbidden root file", result.Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RuntimeMissingFromUpgradeManifest_Fails()
    {
        CreatePayload();
        string manifestPath = Path.Combine(_root, "DeskBox.InstallManifest.txt");
        File.WriteAllLines(manifestPath, File.ReadAllLines(manifestPath).Where(path => path != "MoYuHost/coreclr.dll"));

        AuditResult result = await RunAuditAsync();

        Assert.NotEqual(0, result.ExitCode);
        Assert.Contains("MoYuHost/coreclr.dll", result.Error, StringComparison.Ordinal);
    }

    private void CreatePayload()
    {
        foreach (string path in new[]
                 {
                     "DeskBox.exe", "DeskBox.Updater.exe", "DeskBox.ThumbnailProxy.exe", "DeskBox.pri",
                     "DeskBox.InstallManifest.txt", "Microsoft.UI.Xaml.dll", "Microsoft.UI.Input.dll",
                     "Microsoft.WindowsAppRuntime.dll", "Microsoft.WindowsAppRuntime.Insights.Resource.dll",
                     "deskbox_native.dll", "deskbox_desktop_mapping.dll", "Assets/SevenPaws/native/7paws.exe",
                     "Assets/SevenPaws/LICENSE.txt", "Assets/MoYu/web/index.html", "Assets/MoYu/web/assets/audio/SOURCES.md",
                     "MoYuHost/DeskBox.MoYuHost.exe", "MoYuHost/DeskBox.MoYuHost.dll", "MoYuHost/System.Windows.Forms.dll",
                     "MoYuHost/Microsoft.Web.WebView2.WinForms.dll", "TemperatureProbe/DeskBox.TemperatureProbe.exe",
                     "TemperatureProbe/DeskBox.TemperatureProbe.dll", "TemperatureProbe/LibreHardwareMonitorLib.dll"
                 })
        {
            WriteFile(path);
        }
        foreach (string hostDirectory in new[] { "MoYuHost", "TemperatureProbe" })
        {
            foreach (string file in new[] { "coreclr.dll", "clrjit.dll", "hostfxr.dll", "hostpolicy.dll", "System.Private.CoreLib.dll" })
            {
                WriteFile($"{hostDirectory}/{file}");
            }
        }
        WriteRuntimeConfig("MoYuHost", "DeskBox.MoYuHost", ["Microsoft.NETCore.App", "Microsoft.WindowsDesktop.App"]);
        WriteRuntimeConfig("TemperatureProbe", "DeskBox.TemperatureProbe", ["Microsoft.NETCore.App"]);
        File.WriteAllLines(Path.Combine(_root, "DeskBox.InstallManifest.txt"),
            Directory.EnumerateFiles(_root, "*", SearchOption.AllDirectories)
                .Select(path => Path.GetRelativePath(_root, path).Replace('\\', '/')));
    }

    private void WriteRuntimeConfig(string directory, string name, string[] frameworks) =>
        WriteFile($"{directory}/{name}.runtimeconfig.json", JsonSerializer.Serialize(new
        {
            runtimeOptions = new { includedFrameworks = frameworks.Select(framework => new { name = framework, version = "10.0.14" }) }
        }));

    private void WriteFile(string relativePath, string content = "fixture")
    {
        string path = Path.Combine(_root, relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, content);
    }

    private async Task<AuditResult> RunAuditAsync()
    {
        var startInfo = new ProcessStartInfo("powershell.exe")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        foreach (string argument in new[]
                 {
                     "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
                     TestPaths.FromRepository("scripts/audit-bundled-runtime-payload.ps1"), "-PublishDirectory", _root
                 })
        {
            startInfo.ArgumentList.Add(argument);
        }
        using Process process = Process.Start(startInfo) ?? throw new InvalidOperationException("Unable to start Windows PowerShell.");
        Task<string> output = process.StandardOutput.ReadToEndAsync();
        Task<string> error = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();
        return new AuditResult(process.ExitCode, await output, await error);
    }

    public void Dispose()
    {
        if (Directory.Exists(_root))
        {
            Directory.Delete(_root, recursive: true);
        }
    }

    private sealed record AuditResult(int ExitCode, string Output, string Error);
}
