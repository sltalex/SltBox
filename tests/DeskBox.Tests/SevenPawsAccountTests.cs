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
        using var service = new SevenPawsDesktopService(auth, api);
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
    public async Task SocialSyncRecoversWhenResponseBodyStopsAfterHeaders()
    {
        const string account = "host";
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-social-timeout-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        string snapshotPath = Path.Combine(root, "social.json");
        using var stalledBody = new StalledSocialBody();
        var api = new FixtureSocialApi(account, stalledBody: stalledBody);
        using var service = new SevenPawsDesktopService(new FixtureAuth(account), api);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        Task? worker = null;
        try
        {
            var run = typeof(SevenPawsDesktopService).GetMethod("RunSocialAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
            worker = (Task)run.Invoke(service, [root, account, stop.Token])!;
            await WaitForConnectedAsync(true);
            await stalledBody.Reading.Task.WaitAsync(stop.Token);
            await WaitForConnectedAsync(false);
            await WaitForConnectedAsync(true);
            Assert.False(worker.IsCompleted);
        }
        finally
        {
            await stop.CancelAsync();
            try { if (worker is not null) await worker; }
            finally { Directory.Delete(root, recursive: true); }
        }

        async Task WaitForConnectedAsync(bool expected)
        {
            while (true)
            {
                if (File.Exists(snapshotPath))
                {
                    using var reader = new FileStream(snapshotPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                    if (JsonNode.Parse(reader)?["connected"]?.GetValue<bool>() == expected) return;
                }
                await Task.Delay(50, stop.Token);
            }
        }
    }

    [Fact]
    public async Task SettingsPartyErrorIsPublishedForTheDesktopCatEvenWithAnotherCommandInTheBatch()
    {
        const string account = "host";
        const string settingsId = "0123456789abcdef0123456789abcdef";
        const string otherId = "fedcba9876543210fedcba9876543210";
        const string hungerMessage = "有小猫饿了，吃点东西再聚会吧。";
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-settings-notice-" + Guid.NewGuid().ToString("N"));
        string commands = Path.Combine(root, "social-commands");
        string snapshotPath = Path.Combine(root, "social.json");
        Directory.CreateDirectory(commands);
        using var service = new SevenPawsDesktopService(new FixtureAuth(account), new FixtureSocialApi(account, hungerMessage));
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        Task? worker = null;
        try
        {
            string hash = SevenPawsDesktopService.OutfitHash(SevenPawsDesktopService.ReadOutfit(root));
            File.WriteAllText(Path.Combine(root, "cloud-baseline.json"), new JsonObject { ["revision"] = 1, ["hash"] = hash }.ToJsonString());
            string settingsCommand = Path.Combine(commands, "settings-" + settingsId + ".json");
            File.WriteAllText(settingsCommand, new JsonObject { ["action"] = "party_join", ["operation_id"] = settingsId }.ToJsonString());
            File.SetCreationTimeUtc(settingsCommand, DateTime.UtcNow.AddSeconds(-10));
            File.WriteAllText(Path.Combine(commands, otherId + ".json"),
                new JsonObject { ["action"] = "wave", ["operation_id"] = otherId }.ToJsonString());

            var run = typeof(SevenPawsDesktopService).GetMethod("RunSocialAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
            worker = (Task)run.Invoke(service, [root, account, stop.Token])!;
            while (!File.Exists(snapshotPath)) await Task.Delay(25, stop.Token);

            using var snapshot = new FileStream(snapshotPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var state = JsonNode.Parse(snapshot)!;
            Assert.True(state["connected"]!.GetValue<bool>());
            Assert.Equal(otherId, state["result_id"]!.GetValue<string>());
            Assert.Equal(settingsId, state["settings_result_id"]!.GetValue<string>());
            Assert.Equal("已同步", state["message"]!.GetValue<string>());

            var notices = JsonNode.Parse(File.ReadAllText(Path.Combine(root, "settings-notices.json")))!["items"]!.AsArray();
            var notice = Assert.Single(notices)!;
            Assert.Equal(settingsId, notice["id"]!.GetValue<string>());
            Assert.Equal(hungerMessage, notice["text"]!.GetValue<string>());
            Assert.True(notice["expires_at"]!.GetValue<long>() > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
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

    [Fact]
    public async Task WaterSyncPublishesAcknowledgementBeforeClearingDurableOperation()
    {
        string root = Path.Combine(Path.GetTempPath(), "sevenpaws-water-sync-" + Guid.NewGuid().ToString("N"));
        string outbox = Path.Combine(root, "water-outbox");
        Directory.CreateDirectory(outbox);
        string path = Path.Combine(outbox, "one.json");
        const string id = "0123456789abcdef0123456789abcdef";
        File.WriteAllText(path, new JsonObject
        {
            ["id"] = id, ["kind"] = "prefs", ["prefs"] = new JsonObject { ["goalMl"] = 1600 }
        }.ToJsonString());
        var api = new FixtureWaterApi(id);
        using var service = new SevenPawsDesktopService(new FixtureAuth("owner"), api);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var run = typeof(SevenPawsDesktopService).GetMethod("RunWaterSyncAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
        Task worker = (Task)run.Invoke(service, [root, "owner", stop.Token])!;
        try
        {
            await api.Received.Task.WaitAsync(stop.Token);
            Assert.True(File.Exists(path));
            api.Release.TrySetResult();
            while (File.Exists(path)) await Task.Delay(50, stop.Token);
            JsonNode state = JsonNode.Parse(File.ReadAllText(Path.Combine(root, "water-cloud.json")))!;
            Assert.Equal(1600, state["prefs"]!["goalMl"]!.GetValue<int>());
            Assert.Equal(id, state["ack"]![0]!.GetValue<string>());
        }
        finally
        {
            await stop.CancelAsync();
            await worker;
            Directory.Delete(root, recursive: true);
        }
    }

    private sealed class FixtureWaterApi(string id) : IAuthenticatedAccountApi
    {
        public TaskCompletionSource Received { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<HttpResponseMessage> SendAsync(HttpMethod method, string relativePath, byte[]? jsonBody,
            string? contentEncoding, CancellationToken cancellationToken = default)
        {
            Assert.Equal(HttpMethod.Post, method);
            Assert.Equal("https", new Uri(relativePath).Scheme);
            Assert.EndsWith("/pets/water.php", relativePath);
            JsonNode request = JsonNode.Parse(jsonBody!)!;
            Assert.Equal("owner", request["owner"]!.GetValue<string>());
            Assert.Equal(id, request["ops"]![0]!["id"]!.GetValue<string>());
            Received.TrySetResult();
            await Release.Task.WaitAsync(cancellationToken);
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent($$"""{"entries":[],"nudges":[],"prefs":{"goalMl":1600},"ack":["{{id}}"]}""")
            };
        }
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

    private sealed class StalledSocialBody : HttpContent
    {
        public TaskCompletionSource Reading { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context, CancellationToken cancellationToken)
        {
            Reading.TrySetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        }

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            SerializeToStreamAsync(stream, context, CancellationToken.None);

        protected override bool TryComputeLength(out long length)
        {
            length = 0;
            return false;
        }
    }

    private sealed class FixtureSocialApi(string account, string? partyError = null, HttpContent? stalledBody = null) : IAuthenticatedAccountApi
    {
        private int _stateCount;
        public int CommandCount { get; private set; }
        public TaskCompletionSource SecondStateRequest { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task<HttpResponseMessage> SendAsync(HttpMethod method, string relativePath, byte[]? jsonBody,
            string? contentEncoding, CancellationToken cancellationToken = default)
        {
            string? action = JsonNode.Parse(jsonBody!)!["action"]?.GetValue<string>();
            if (action == "state")
            {
                if (++_stateCount == 2)
                {
                    SecondStateRequest.TrySetResult();
                    if (stalledBody is not null)
                        return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = stalledBody });
                }
            }
            else CommandCount++;
            if (action == "party_join" && partyError is not null)
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Conflict)
                {
                    Content = new StringContent(new JsonObject { ["message"] = partyError }.ToJsonString())
                });

            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent($$"""
                    {"server_time":{{now}},"me":{"user_id":"{{account}}","name":"Cat","revision":1,"outfit":{"coat":"tuxedo","cats":[]} },"sessions":[
                        {"kind":"visit","status":"active","sender":"{{account}}","recipient":"target","expires_at":{{now + 30}} }]}
                    """)
            });
        }
    }
}
