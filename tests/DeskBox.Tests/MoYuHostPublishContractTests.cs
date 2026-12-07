using System.Diagnostics;

namespace DeskBox.Tests;

public sealed class MoYuHostPublishContractTests : IDisposable
{
    private readonly string _tempRoot = Path.Combine(
        Path.GetTempPath(), "DeskBox.MoYuHost.Publish.Tests", Guid.NewGuid().ToString("N"));

    [Theory]
    [InlineData("x64", "win-x64")]
    [InlineData("ARM64", "win-arm64")]
    public async Task Publish_IsolatesTheWinFormsHostFromParentAotAndIncludesPrivateRuntime(
        string platform, string runtimeIdentifier)
    {
        ProcessResult result = await RunPublishTargetAsync(platform, runtimeIdentifier, incomplete: false);

        Assert.True(result.ExitCode == 0, result.Output);
        string outputRoot = Path.Combine(_tempRoot, "publish");
        foreach (string fileName in new[]
                 {
                     "DeskBox.MoYuHost.exe", "coreclr.dll", "hostfxr.dll", "System.Windows.Forms.dll"
                 })
        {
            Assert.True(File.Exists(Path.Combine(outputRoot, "MoYuHost", fileName)), fileName);
            Assert.False(File.Exists(Path.Combine(outputRoot, fileName)), fileName);
        }
    }

    [Fact]
    public async Task Publish_RejectsHostPayloadWithoutPrivateDesktopRuntime()
    {
        ProcessResult result = await RunPublishTargetAsync("x64", "win-x64", incomplete: true);

        Assert.NotEqual(0, result.ExitCode);
        Assert.Contains("MoYuHost publish must include its private .NET Desktop Runtime.", result.Output);
    }

    [Theory]
    [InlineData("x64", "win-x64")]
    [InlineData("ARM64", "win-arm64")]
    public async Task OnlinePublish_IsolatesParentAotAndExcludesPrivateRuntime(string platform, string rid)
    {
        ProcessResult result = await RunPublishTargetAsync(platform, rid, incomplete: false, online: true);
        Assert.True(result.ExitCode == 0, result.Output);
        string root = Path.Combine(_tempRoot, "publish", "MoYuHost");
        Assert.True(File.Exists(Path.Combine(root, "DeskBox.MoYuHost.exe")));
        Assert.True(File.Exists(Path.Combine(root, "DeskBox.MoYuHost.runtimeconfig.json")));
        Assert.False(File.Exists(Path.Combine(root, "coreclr.dll")));
        Assert.False(File.Exists(Path.Combine(root, "System.Windows.Forms.dll")));
    }

    private async Task<ProcessResult> RunPublishTargetAsync(
        string platform, string runtimeIdentifier, bool incomplete, bool online = false)
    {
        Directory.CreateDirectory(_tempRoot);
        string fixtureProject = Path.Combine(_tempRoot, "MoYuHostFixture.proj");
        await File.WriteAllTextAsync(fixtureProject, """
            <Project>
              <Target Name="ValidateHostProperties">
                <Error Condition="'$(PublishAot)' != 'false'" Text="The WinForms host inherited parent AOT." />
                <Error Condition="'$(PublishTrimmed)' != 'false'" Text="The WinForms host inherited parent trimming." />
                <Error Condition="'$(PublishSingleFile)' != 'false'" Text="The WinForms host inherited single-file publishing." />
                <Error Condition="'$(SelfContained)' != '$(ExpectedSelfContained)'" Text="Incorrect helper runtime mode." />
                <Error Condition="'$(MoYuBuildRid)' != '$(ExpectedMoYuRid)'" Text="The host runtime architecture is incorrect." />
                <Error Condition="'$(JsonSerializerIsReflectionEnabledByDefault)' == 'false'" Text="The host inherited parent JSON settings." />
                <Error Condition="'$(DeskBoxAotAudit)' == 'true'" Text="The host inherited the parent AOT audit profile." />
              </Target>
              <Target Name="Restore" DependsOnTargets="ValidateHostProperties">
                <Error Condition="'$(MoYuRestoreOnly)' != 'true'" Text="Restore must use its own project identity." />
              </Target>
              <Target Name="Publish" DependsOnTargets="ValidateHostProperties">
                <MakeDir Directories="$(PublishDir)" />
                <WriteLinesToFile File="$(PublishDir)DeskBox.MoYuHost.exe" Lines="fixture" Overwrite="true" />
                <WriteLinesToFile File="$(PublishDir)DeskBox.MoYuHost.runtimeconfig.json" Lines="fixture" Overwrite="true" Condition="'$(IncompleteMoYuPayload)' != 'true'" />
                <ItemGroup Condition="'$(IncompleteMoYuPayload)' != 'true' and '$(SelfContained)' == 'true'">
                  <RuntimeFile Include="coreclr.dll;hostfxr.dll;System.Windows.Forms.dll" />
                </ItemGroup>
                <WriteLinesToFile File="$(PublishDir)%(RuntimeFile.Identity)" Lines="fixture" Overwrite="true" Condition="'@(RuntimeFile)' != ''" />
              </Target>
            </Project>
            """);
        var startInfo = new ProcessStartInfo
        {
            FileName = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet",
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        foreach (string argument in new[]
                 {
                     "msbuild", TestPaths.FromRepository("src/DeskBox/DeskBox.csproj"), "-nologo",
                     "-t:PublishMoYuHost", "-p:Configuration=Release", $"-p:Platform={platform}",
                     $"-p:RuntimeIdentifier={runtimeIdentifier}", $"-p:ExpectedMoYuRid={runtimeIdentifier}",
                     $"-p:MoYuHostProject={fixtureProject}", $"-p:PublishDir={Path.Combine(_tempRoot, "publish")}",
                     $"-p:IncompleteMoYuPayload={incomplete.ToString().ToLowerInvariant()}",
                     "-p:PublishAot=true", "-p:SelfContained=true", "-p:PublishTrimmed=true",
                     "-p:PublishSingleFile=true", "-p:WindowsAppSDKSelfContained=true",
                     $"-p:DeskBoxOnlineDependencies={online.ToString().ToLowerInvariant()}",
                     $"-p:ExpectedSelfContained={(!online).ToString().ToLowerInvariant()}", "-p:DeskBoxAotAudit=true", "-p:JsonSerializerIsReflectionEnabledByDefault=false"
                 })
        {
            startInfo.ArgumentList.Add(argument);
        }

        using Process process = Process.Start(startInfo)
            ?? throw new InvalidOperationException("Unable to start MSBuild.");
        Task<string> stdout = process.StandardOutput.ReadToEndAsync();
        Task<string> stderr = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        try
        {
            await process.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            throw;
        }
        return new ProcessResult(process.ExitCode, await stdout + Environment.NewLine + await stderr);
    }

    public void Dispose()
    {
        if (Directory.Exists(_tempRoot)) Directory.Delete(_tempRoot, recursive: true);
    }

    private sealed record ProcessResult(int ExitCode, string Output);
}
