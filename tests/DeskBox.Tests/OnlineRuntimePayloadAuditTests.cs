using System.Diagnostics;
using System.Text.Json;

namespace DeskBox.Tests;

public sealed class OnlineRuntimePayloadAuditTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "DeskBoxOnlineAudit", Guid.NewGuid().ToString("N"));

    [Fact]
    public async Task FrameworkDependentHelpersAndBootstrap_Pass()
    {
        CreatePayload();
        var result = await RunAudit();
        Assert.True(result.Code == 0, result.Output);
        using var json = JsonDocument.Parse(result.Output);
        Assert.Equal("online", json.RootElement.GetProperty("dependencyMode").GetString());
        Assert.False(json.RootElement.GetProperty("runtimeInstallersEmbedded").GetBoolean());
    }

    [Theory]
    [InlineData("MoYuHost/coreclr.dll")]
    [InlineData("TemperatureProbe/hostfxr.dll")]
    [InlineData("Microsoft.UI.Xaml.dll")]
    [InlineData("Microsoft.WindowsAppRuntime.Insights.Resource.dll")]
    [InlineData("MicrosoftEdgeWebView2RuntimeInstallerX64.exe")]
    public async Task AccidentallyBundledRuntime_Fails(string file)
    {
        CreatePayload();
        Write(file, "unexpected runtime");
        var result = await RunAudit();
        Assert.NotEqual(0, result.Code);
        Assert.Contains(file, result.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task HelperWithWrongFrameworkVersion_Fails()
    {
        CreatePayload();
        Write("MoYuHost/DeskBox.MoYuHost.runtimeconfig.json", """{"runtimeOptions":{"framework":{"name":"Microsoft.WindowsDesktop.App","version":"9.0.0"}}}""");
        var result = await RunAudit();
        Assert.NotEqual(0, result.Code);
        Assert.Contains("must request shared", result.Output, StringComparison.Ordinal);
    }

    private void CreatePayload()
    {
        foreach (var file in new[] {
            "DeskBox.exe", "DeskBox.Updater.exe", "DeskBox.ThumbnailProxy.exe", "DeskBox.pri",
            "deskbox_native.dll", "deskbox_desktop_mapping.dll", "Microsoft.WindowsAppRuntime.Bootstrap.dll",
            "Assets/SevenPaws/native/喵咪.exe", "Assets/SevenPaws/LICENSE.txt",
            "Assets/MoYu/web/index.html", "Assets/MoYu/web/assets/audio/SOURCES.md",
            "MoYuHost/DeskBox.MoYuHost.exe", "MoYuHost/DeskBox.MoYuHost.dll", "MoYuHost/DeskBox.MoYuHost.deps.json",
            "MoYuHost/Microsoft.Web.WebView2.WinForms.dll", "TemperatureProbe/DeskBox.TemperatureProbe.exe",
            "TemperatureProbe/DeskBox.TemperatureProbe.dll", "TemperatureProbe/DeskBox.TemperatureProbe.deps.json",
            "TemperatureProbe/LibreHardwareMonitorLib.dll"
        }) Write(file, "fixture");
        Write("MoYuHost/DeskBox.MoYuHost.runtimeconfig.json", """{"runtimeOptions":{"frameworks":[{"name":"Microsoft.NETCore.App","version":"10.0.0"},{"name":"Microsoft.WindowsDesktop.App","version":"10.0.0"}]}}""");
        Write("TemperatureProbe/DeskBox.TemperatureProbe.runtimeconfig.json", """{"runtimeOptions":{"framework":{"name":"Microsoft.NETCore.App","version":"10.0.0"}}}""");
        var entries = Directory.GetFiles(_root, "*", SearchOption.AllDirectories).Select(f => Path.GetRelativePath(_root, f).Replace('\\', '/')).Append("DeskBox.InstallManifest.txt");
        Write("DeskBox.InstallManifest.txt", string.Join('\n', entries));
    }

    private void Write(string file, string content)
    {
        var path = Path.Combine(_root, file);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, content);
    }

    private async Task<(int Code, string Output)> RunAudit()
    {
        var info = new ProcessStartInfo("powershell.exe") {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (var arg in new[] { "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", TestPaths.FromRepository("scripts/audit-online-runtime-payload.ps1"), "-PublishDirectory", _root }) info.ArgumentList.Add(arg);
        using var process = Process.Start(info)!;
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        try { await process.WaitForExitAsync(timeout.Token); }
        catch (OperationCanceledException) { process.Kill(entireProcessTree: true); throw; }
        return (process.ExitCode, await stdout + await stderr);
    }

    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, true); }
}
