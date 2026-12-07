using System.Diagnostics;

namespace DeskBox.Tests;

public sealed class WindowsAppRuntimeReadinessTests
{
    [Theory]
    [InlineData("installer/DeskBox.Dependencies.iss")]
    [InlineData("installer/DeskBox.Dependencies.arm64.iss")]
    public void InstallerUsesStartupProbeInOriginalUsersSession(string file)
    {
        string code = File.ReadAllText(TestPaths.FromRepository(file));
        Assert.Contains("check-windows-app-runtime.ps1", code, StringComparison.Ordinal);
        Assert.Contains("ExecAsOriginalUser(", code, StringComparison.Ordinal);
        Assert.DoesNotContain("Get-AppxPackage -AllUsers", code, StringComparison.Ordinal);
        Assert.Contains("FileName = WindowsAppRuntimeInstallerName", code, StringComparison.Ordinal);
    }

    [Fact]
    public async Task InventoryCanExistWhileBootstrapRejectsRequiredVersion()
    {
        // The same DLL and entry point as the application: no UI, no runtime installation.
        string nugetRoot = Environment.GetEnvironmentVariable("NUGET_PACKAGES") ??
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
        string packageRoot = Path.Combine(nugetRoot, "microsoft.windowsappsdk.foundation");
        string bootstrap = Directory.GetFiles(packageRoot, "Microsoft.WindowsAppRuntime.Bootstrap.dll", SearchOption.AllDirectories)
            .First(file => file.Contains($"{Path.DirectorySeparatorChar}win-x64{Path.DirectorySeparatorChar}", StringComparison.Ordinal));
        var start = new ProcessStartInfo("powershell.exe") {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (string arg in new[] { "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
            TestPaths.FromRepository("scripts/check-windows-app-runtime.ps1"),
            "-BootstrapPath", bootstrap, "-MinimumVersion", "65535.0.0.0" })
            start.ArgumentList.Add(arg);
        using var process = Process.Start(start)!;
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(30));
        Assert.Equal(1, process.ExitCode);
        Assert.Contains("HRESULT=0x", await stdout + await stderr, StringComparison.Ordinal);
    }
}
