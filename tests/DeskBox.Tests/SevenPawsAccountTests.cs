using System.Net;
using System.Reflection;
using System.Text.Json.Nodes;
using DeskBox.Contracts;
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
    public void LocalActivityStatusOnlyReadsRecentHelperState()
    {
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-local-activity-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            string path = Path.Combine(root, "cat-activities-state.json");
            Assert.Null(SevenPawsDesktopService.ReadActivityState(root, 100));
            File.WriteAllText(path, """{"timestamp":100,"ready":true,"fishing":{"active":true}}""");
            Assert.True(SevenPawsDesktopService.ReadActivityState(root, 115)?["fishing"]?["active"]?.GetValue<bool>() == true);
            Assert.Null(SevenPawsDesktopService.ReadActivityState(root, 116));
            Assert.Null(SevenPawsDesktopService.ReadActivityState(root, 98));
            File.WriteAllText(path, """{"timestamp":"100"}""");
            Assert.Null(SevenPawsDesktopService.ReadActivityState(root, 100));
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    [Fact]
    public async Task LockedSocialSnapshotRecoversWithoutRestartingWorkerOrReplayingCommand()
    {
        const string account = "host";
        const string commandId = "0123456789abcdef0123456789abcdef";
        const string oldSnapshot = """{"connected":false,"message":"Old status"}""";
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-social-lock-" + Guid.NewGuid().ToString("N"));
        string commands = Path.Combine(root, "social-commands");
        string commandPath = Path.Combine(commands, commandId + ".json");
        string snapshotPath = Path.Combine(root, "social.json");
        Directory.CreateDirectory(commands);

        var auth = new FixtureAuth(account);
        var api = new FixtureSocialApi(account);
        using var access = new GrayTestAccessService(auth, api);
        using var service = new SevenPawsDesktopService(auth, api, access);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        Task? worker = null;
        try
        {
            File.WriteAllText(snapshotPath, oldSnapshot);
            File.WriteAllText(commandPath, new JsonObject { ["action"] = "wave", ["operation_id"] = commandId }.ToJsonString());
            string hash = SevenPawsDesktopService.OutfitHash(SevenPawsDesktopService.ReadOutfit(root));
            File.WriteAllText(Path.Combine(root, "cloud-baseline.json"), new JsonObject { ["revision"] = 1, ["hash"] = hash }.ToJsonString());

            using (var reader = new FileStream(snapshotPath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                var run = typeof(SevenPawsDesktopService).GetMethod("RunSocialAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
                worker = (Task)run.Invoke(service, [root, account, stop.Token])!;
                // A second state poll proves the first write was attempted with the read lock held.
                Assert.Same(api.SecondStateRequest.Task,
                    await Task.WhenAny(api.SecondStateRequest.Task, worker).WaitAsync(stop.Token));
                Assert.Equal(oldSnapshot, File.ReadAllText(snapshotPath));
                Assert.False(File.Exists(commandPath));
            }

            while (true)
            {
                using (var reader = new FileStream(snapshotPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    var state = JsonNode.Parse(reader);
                    if (state?["result_id"]?.GetValue<string>() == commandId)
                    {
                        Assert.True(state["connected"]?.GetValue<bool>() == true);
                        break;
                    }
                }
                await Task.Delay(50, stop.Token);
            }
            Assert.False(worker.IsCompleted);
            await stop.CancelAsync();
            await worker;
            Assert.Empty(Directory.GetFiles(root, "social.json.*.tmp"));
            Assert.Equal(1, api.CommandCount);
        }
        finally
        {
            await stop.CancelAsync();
            try { if (worker is not null) await worker; }
            finally { Directory.Delete(root, recursive: true); }
        }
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

    private sealed class FixtureAuth(string account) : IAuthSession
    {
        public event Action? SessionChanged { add { } remove { } }
        public bool IsAuthenticated => true;
        public AuthUser CurrentUser { get; } = new(account, account);
        public Task<AuthUser> RegisterAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AuthUser> SignInAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task RefreshAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task RestoreAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SignOutAsync(CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }

    private sealed class FixtureSocialApi(string account) : IAuthenticatedAccountApi
    {
        private int _stateCount;
        public int CommandCount { get; private set; }
        public TaskCompletionSource SecondStateRequest { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task<HttpResponseMessage> SendAsync(HttpMethod method, string relativePath, byte[]? jsonBody,
            string? contentEncoding, CancellationToken cancellationToken = default)
        {
            if (JsonNode.Parse(jsonBody!)!["action"]?.GetValue<string>() == "state")
            {
                if (++_stateCount == 2) SecondStateRequest.TrySetResult();
            }
            else CommandCount++;

            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent($$"""
                    {"server_time":{{now}},"me":{"user_id":"{{account}}","name":"Cat","revision":1},"sessions":[
                        {"kind":"visit","status":"active","sender":"{{account}}","recipient":"target","expires_at":{{now + 30}} }]}
                    """)
            });
        }
    }
}
