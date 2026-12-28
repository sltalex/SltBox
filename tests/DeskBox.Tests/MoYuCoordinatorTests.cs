using System.Net;
using System.IO.Pipes;
using System.Text.Json.Nodes;
using DeskBox.Contracts;
using DeskBox.Core.Persistence;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class MoYuCoordinatorTests
{
    [Fact]
    public async Task WallpaperDefaultsOnAndPreservesAnExplicitOffPreference()
    {
        using var root = new TestDirectory();
        using (var pond = new MoYuCoordinator(new TestAuth(), new TestApi(), root.Path,
                   CreatePond("seed"), canAccess: () => true))
        {
            Assert.True(pond.WallpaperEnabled);
            await pond.SetWallpaperAsync(false);
        }

        using var reopened = new MoYuCoordinator(new TestAuth(), new TestApi(), root.Path,
            CreatePond("seed"), canAccess: () => true);
        Assert.False(reopened.WallpaperEnabled);
    }

    [Fact]
    public async Task DeniedAccountCannotSaveSyncOrStartWallpaperAndKeepsItsPond()
    {
        using var root = new TestDirectory();
        bool allowed = false;
        using var pond = new MoYuCoordinator(new TestAuth(), new TestApi(), root.Path,
            CreatePond("saved fish"), canAccess: () => allowed);
        pond.SetActive(true);
        Assert.False(pond.Submit(pond.Session, Sequence(pond), CreatePond("denied edit")));
        await pond.SyncNowAsync();
        await Assert.ThrowsAsync<InvalidOperationException>(() => pond.SetWallpaperAsync(true));
        pond.SetSurface("widget", true);
        Assert.False(pond.MayPlayAudio("widget"));
        AssertPond(pond, "saved fish");
        allowed = true;
        Assert.True(pond.Submit(pond.Session, Sequence(pond), CreatePond("allowed edit")));
        Assert.True(pond.MayPlayAudio("widget"));
        allowed = false;
        Assert.False(pond.Submit(pond.Session, Sequence(pond), CreatePond("denied again")));
        await pond.SyncNowAsync();
        Assert.False(pond.MayPlayAudio("widget"));
        AssertPond(pond, "allowed edit");
    }

    [Fact]
    public async Task PipePreservesConcurrentFramesAndClosesWithTheHost()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var token = timeout.Token;
        string name = $"deskbox-moyu-test-{Guid.NewGuid():N}";
        using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        await Task.WhenAll(server.WaitForConnectionAsync(token), client.ConnectAsync(token));
        var box = new MoYuPipe(server);
        var wallpaper = new MoYuPipe(client);
        string state = new('锦', 100_000);
        const string pause = """{"type":"visibility","paused":true}""";
        Task writes = Task.WhenAll(box.SendAsync(state, token), box.SendAsync(pause, token));
        string[] frames = [await wallpaper.ReceiveAsync(token), await wallpaper.ReceiveAsync(token)];
        await writes;
        Assert.Contains(state, frames);
        Assert.Contains(pause, frames);
        Task ready = wallpaper.SendAsync("""{"type":"ready"}""", token);
        Assert.Equal("""{"type":"ready"}""", await box.ReceiveAsync(token));
        await ready;
        server.Dispose();
        await Assert.ThrowsAsync<EndOfStreamException>(() => wallpaper.ReceiveAsync(token));
    }

    [Fact]
    public async Task SwitchingAccountsCancelsTheOldRequestAndNeverCopiesTheGuestPond()
    {
        using var root = new TestDirectory();
        var auth = new TestAuth();
        var waiting = new TaskCompletionSource<CancellationToken>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource<HttpResponseMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
        var api = new TestApi { Send = (_, _, token) => { waiting.SetResult(token); return finish.Task; } };
        using var pond = new MoYuCoordinator(auth, api, root.Path, CreatePond("default"), canAccess: () => true);
        Task oldRequest = pond.SyncNowAsync();
        CancellationToken oldToken = await waiting.Task.WaitAsync(TimeSpan.FromSeconds(5));
        auth.Switch(null);
        Assert.True(oldToken.IsCancellationRequested);
        Assert.True(pond.Submit(pond.Session, Sequence(pond), CreatePond("guest edit")));
        auth.Switch("bob");
        AssertPond(pond, "default");
        finish.SetResult(Response("alice", 99, CreatePond("old response")));
        await oldRequest;
        AssertPond(pond, "default");
        auth.Switch(null);
        AssertPond(pond, "guest edit");
    }

    [Fact]
    public async Task TwoClientsReplaceTheSamePondAndKeepTheirOwnRecoveryAndDeviceSettings()
    {
        using var a = new TestDirectory();
        using var b = new TestDirectory();
        int version = 0;
        JsonObject? server = null;
        var api = new TestApi
        {
            Respond = (method, body) =>
            {
                if (method == HttpMethod.Put)
                {
                    version++;
                    var request = JsonNode.Parse(body!)!;
                    Assert.Equal(2, request["pond_format"]!.GetValue<int>());
                    server = request["state"]!.AsObject();
                    Assert.Null(server["pond"]!["settings"]!["quality"]);
                }
                return Task.FromResult(Response("alice", version, server));
            }
        };
        JsonObject seed = CreatePond("first", "released");
        using var first = new MoYuCoordinator(new TestAuth(), api, a.Path, seed, canAccess: () => true);
        using var second = new MoYuCoordinator(new TestAuth(), api, b.Path, seed, canAccess: () => true);
        await first.SyncNowAsync();
        Assert.Equal(0, version);
        Assert.True(first.Submit(first.Session, Sequence(first), seed.DeepClone().AsObject(), new JsonObject { ["quality"] = "eco" }));
        await first.SyncNowAsync();
        Assert.Equal(0, version);
        var expanded = CreatePond("first", "released", "new");
        expanded["pond"]!["fish"]![2]!["palette"] = 15;
        expanded["pond"]!["settings"]!["turtleCollection"] = JsonNode.Parse("""
            [{"id":"turtle-1","name":"团子","variant":3,"size":1.2}]
            """);
        Assert.True(first.Submit(first.Session, Sequence(first), expanded));
        await first.SyncNowAsync();
        await second.SyncNowAsync();
        AssertPond(second, "first", "released", "new");
        var synced = second.Message()["state"]!["pond"]!;
        Assert.Equal(15, synced["fish"]![2]!["palette"]!.GetValue<int>());
        Assert.Equal("团子", synced["settings"]!["turtleCollection"]![0]!["name"]!.GetValue<string>());
        Assert.True(second.Submit(second.Session, Sequence(second), CreatePond("new")));
        await second.SyncNowAsync();
        await first.SyncNowAsync();
        AssertPond(first, "new");
        Assert.Equal("eco", first.Message()["local"]!["quality"]!.GetValue<string>());
        Assert.Null(second.Message()["local"]!["quality"]);
        long current = Sequence(first);
        await first.SyncNowAsync();
        Assert.Equal(2, version);
        Assert.Equal(current, Sequence(first));

        for (int i = 0; i < 24; i++)
            Assert.True(first.Submit(first.Session, Sequence(first), CreatePond($"edit {i}")));
        string[] copies = Directory.GetFiles(first.RecoveryDirectory);
        Assert.Equal(20, copies.Length);
        first.Restore(copies.Order().First(), first.Session);
        AssertPond(first, "edit 3");
        Assert.Empty(Directory.GetFiles(a.Path, "*.tmp", SearchOption.AllDirectories));
        using var restored = new MoYuCoordinator(new TestAuth(), api, a.Path, seed, canAccess: () => true);
        AssertPond(restored, "edit 3");
    }

    [Fact]
    public void RestoreRejectsConfirmationFromAnExpiredAccountSession()
    {
        using var root = new TestDirectory();
        var auth = new TestAuth();
        using var pond = new MoYuCoordinator(auth, new TestApi(), root.Path, CreatePond("seed"), canAccess: () => true);
        Assert.True(pond.Submit(pond.Session, Sequence(pond), CreatePond("before")));
        Assert.True(pond.Submit(pond.Session, Sequence(pond), CreatePond("current")));
        string copy = Assert.Single(Directory.GetFiles(pond.RecoveryDirectory));
        string oldSession = pond.Session;

        auth.Switch(null);
        auth.Switch("alice");
        Assert.Throws<InvalidOperationException>(() => pond.Restore(copy, oldSession));
        AssertPond(pond, "current");
        pond.Restore(copy, pond.Session);
        AssertPond(pond, "before");
    }

    [Fact]
    public void BackgroundSyncDebouncesEditsCapsContinuousWaitAndPollsWhenIdle()
    {
        using var root = new TestDirectory();
        var time = new ManualTime();
        var requests = new List<(HttpMethod Method, string? Name)>();
        int version = 0;
        JsonObject? remote = null;
        var api = new TestApi
        {
            Respond = (method, body) =>
            {
                string? name = null;
                if (method == HttpMethod.Put)
                {
                    remote = JsonNode.Parse(body!)!["state"]!.AsObject();
                    name = remote["pond"]!["fish"]![0]!["name"]!.GetValue<string>();
                    version++;
                }
                requests.Add((method, name));
                return Task.FromResult(Response("alice", version, remote));
            }
        };
        using var pond = new MoYuCoordinator(new TestAuth(), api, root.Path, CreatePond("seed"), time, canAccess: () => true);
        void Edit(string name) => Assert.True(pond.Submit(pond.Session, Sequence(pond), CreatePond(name)));
        string statePath = new MoYuStateStore(root.Path, "alice").StatePath;

        pond.SetActive(true);
        time.Advance(1);
        Assert.Equal([(HttpMethod.Get, (string?)null)], requests);

        Edit("quiet");
        Assert.Contains("quiet", File.ReadAllText(statePath));
        time.Advance(1);
        Assert.Single(requests);
        time.Advance(1);
        Assert.Equal((HttpMethod.Put, "quiet"), requests[1]);

        Edit("edit 0");
        for (int i = 1; i < 10; i++)
        {
            time.Advance(1);
            Assert.Equal(2, requests.Count);
            Edit($"edit {i}");
        }
        time.Advance(1);
        Assert.Equal((HttpMethod.Put, "edit 9"), requests[2]);

        time.Advance(29);
        Assert.Equal(3, requests.Count);
        long beforePull = Sequence(pond);
        time.Advance(1);
        Assert.Equal((HttpMethod.Get, (string?)null), requests[3]);
        Assert.Equal(beforePull, Sequence(pond));
        pond.SetActive(false);
        time.Advance(31);
        Assert.Equal(4, requests.Count);
    }

    [Fact]
    public void AtomicReplacementKeepsPreviousSnapshotWhenDestinationCannotBeReplaced()
    {
        using var root = new TestDirectory();
        var store = new MoYuStateStore(root.Path, "alice");
        var old = new JsonObject { ["state"] = CreatePond("before"), ["version"] = 1 };
        var next = new JsonObject { ["state"] = CreatePond("after"), ["version"] = 2 };
        store.Write(old, replacing: false);

        using (File.Open(store.StatePath, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            Assert.True(Record.Exception(() => store.Write(next, replacing: true)) is IOException or UnauthorizedAccessException);
            Assert.True(JsonNode.DeepEquals(old, store.Read()));
            Assert.Empty(Directory.GetFiles(root.Path, "*.tmp", SearchOption.AllDirectories));
        }

        store.Write(next, replacing: true);
        Assert.True(JsonNode.DeepEquals(next, store.Read()));
        var backups = Directory.GetFiles(Path.Combine(store.DirectoryPath, "recovery"), "*.json");
        Assert.NotEmpty(backups);
        Assert.All(backups, path => Assert.True(JsonNode.DeepEquals(old, JsonNode.Parse(File.ReadAllText(path)))));
    }

    [Fact]
    public async Task ARejectedSnapshotStaysLocalUntilACorrectionCanBeSubmitted()
    {
        using var root = new TestDirectory();
        var api = new TestApi { Respond = (_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.UnprocessableEntity)) };
        using var pond = new MoYuCoordinator(new TestAuth(), api, root.Path, CreatePond("default"), canAccess: () => true);
        Assert.True(pond.Submit(pond.Session, Sequence(pond), CreatePond("invalid")));
        await pond.SyncNowAsync();
        api.Respond = (method, _) =>
        {
            Assert.Equal(HttpMethod.Get, method);
            return Task.FromResult(Response("alice", 1, CreatePond("old cloud")));
        };
        await pond.SyncNowAsync();
        AssertPond(pond, "invalid");
        Assert.Contains("拒绝", pond.Status);
        Assert.True(pond.Submit(pond.Session, Sequence(pond), CreatePond("corrected")));
        api.Respond = (method, body) =>
        {
            Assert.Equal(HttpMethod.Put, method);
            Assert.Equal("corrected", JsonNode.Parse(body!)!["state"]!["pond"]!["fish"]![0]!["name"]!.GetValue<string>());
            return Task.FromResult(Response("alice", 2, CreatePond("corrected")));
        };
        await pond.SyncNowAsync();
        Assert.Equal("已同步 · 版本 2", pond.Status);
    }

    [Fact]
    public async Task AcknowledgingAnOlderCommitDoesNotDiscardNewerLocalEditsOrResurrectReleasedFish()
    {
        string root = Path.Combine(Path.GetTempPath(), $"deskbox-moyu-{Guid.NewGuid():N}");
        var auth = new TestAuth();
        var api = new TestApi();
        JsonObject seed = CreatePond("first", "released");
        try
        {
            using var pond = new MoYuCoordinator(auth, api, root, seed, canAccess: () => true);
            Assert.True(pond.Submit(pond.Session, Sequence(pond), seed));
            long oldSequence = Sequence(pond);
            var firstChange = CreatePond("renamed", "released");
            Assert.True(pond.Submit(pond.Session, oldSequence, firstChange));

            var received = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            var finish = new TaskCompletionSource<HttpResponseMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
            api.Respond = (_, body) =>
            {
                received.SetResult(JsonNode.Parse(body!)!["operation_id"]!.GetValue<string>());
                return finish.Task;
            };
            Task sending = pond.SyncNowAsync();
            string operationId = await received.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var secondChange = CreatePond("renamed");
            Assert.True(pond.Submit(pond.Session, Sequence(pond), secondChange));
            finish.SetResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable));
            await sending;

            // An ambiguous response is retried with the original ID, even when a newer edit is waiting.
            api.Respond = (method, body) =>
            {
                Assert.Equal(HttpMethod.Put, method);
                JsonNode request = JsonNode.Parse(body!)!;
                Assert.Equal(operationId, request["operation_id"]!.GetValue<string>());
                Assert.Equal(2, request["state"]!["pond"]!["fish"]!.AsArray().Count);
                return Task.FromResult(Response("alice", 2, firstChange));
            };
            await pond.SyncNowAsync();
            Assert.Single(pond.Message()["state"]!["pond"]!["fish"]!.AsArray());
            Assert.Contains("待同步", pond.Status);

            api.Respond = (method, body) =>
            {
                Assert.Equal(HttpMethod.Put, method);
                JsonNode request = JsonNode.Parse(body!)!;
                Assert.NotEqual(operationId, request["operation_id"]!.GetValue<string>());
                Assert.Single(request["state"]!["pond"]!["fish"]!.AsArray());
                return Task.FromResult(Response("alice", 3, secondChange));
            };
            await pond.SyncNowAsync();
            Assert.Equal("已同步 · 版本 3", pond.Status);

            string previousSession = pond.Session;
            auth.Switch("bob");
            Assert.NotEqual(previousSession, pond.Session);
            Assert.False(pond.Submit(previousSession, oldSequence, firstChange));
            Assert.Equal(2, pond.Message()["state"]!["pond"]!["fish"]!.AsArray().Count);
            auth.Switch("alice");
            Assert.Single(pond.Message()["state"]!["pond"]!["fish"]!.AsArray());
            Assert.NotEmpty(Directory.GetFiles(pond.RecoveryDirectory));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    private static long Sequence(MoYuCoordinator pond) => pond.Message()["sequence"]!.GetValue<long>();

    private static void AssertPond(MoYuCoordinator pond, params string[] names) =>
        Assert.Equal(names, pond.Message()["state"]!["pond"]!["fish"]!.AsArray().Select(f => f!["name"]!.GetValue<string>()));

    private static JsonObject CreatePond(params string[] names)
    {
        var fish = new JsonArray(names.Select((name, i) => (JsonNode)new JsonObject
        {
            ["id"] = $"{i}", ["name"] = name, ["palette"] = 0, ["size"] = .75, ["baseSize"] = .75,
            ["eaten"] = 0, ["growthBase"] = 0, ["marks"] = new JsonArray()
        }).ToArray());
        return new JsonObject
        {
            ["schema"] = 1, ["memorial"] = new JsonArray(),
            ["pond"] = new JsonObject { ["fish"] = fish, ["settings"] = new JsonObject() }
        };
    }

    private static HttpResponseMessage Response(string user, long version, JsonObject? state) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(new JsonObject
        {
            ["user_id"] = user, ["version"] = version, ["state"] = state?.DeepClone()
        }.ToJsonString())
    };

    private sealed class TestApi : IAuthenticatedAccountApi
    {
        public Func<HttpMethod, byte[]?, Task<HttpResponseMessage>> Respond { get; set; } =
            (_, _) => throw new InvalidOperationException("Unexpected request.");
        public Func<HttpMethod, byte[]?, CancellationToken, Task<HttpResponseMessage>>? Send { get; set; }

        public Task<HttpResponseMessage> SendAsync(HttpMethod method, string relativePath, byte[]? jsonBody,
            string? contentEncoding, CancellationToken cancellationToken = default)
        {
            Assert.Equal("../moyu/state.php", relativePath);
            return Send?.Invoke(method, jsonBody, cancellationToken) ?? Respond(method, jsonBody);
        }
    }

    private sealed class TestAuth : IAuthSession
    {
        public event Action? SessionChanged;
        public bool IsAuthenticated => CurrentUser is not null;
        public AuthUser? CurrentUser { get; private set; } = new("alice", "Alice");
        internal void Switch(string? id) { CurrentUser = id is null ? null : new(id, id); SessionChanged?.Invoke(); }
        public Task<AuthUser> RegisterAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AuthUser> SignInAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task RefreshAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task RestoreAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SignOutAsync(CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }

    private sealed class TestDirectory : IDisposable
    {
        internal string Path { get; } = Directory.CreateTempSubdirectory("deskbox-moyu-").FullName;
        public void Dispose() => Directory.Delete(Path, recursive: true);
    }

    private sealed class ManualTime : TimeProvider
    {
        private DateTimeOffset _now = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
        private ManualTimer? _timer;
        public override DateTimeOffset GetUtcNow() => _now;
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Assert.Equal(TimeSpan.FromSeconds(1), dueTime);
            Assert.Equal(dueTime, period);
            return _timer = new ManualTimer(() => callback(state));
        }

        internal void Advance(int seconds)
        {
            for (int i = 0; i < seconds; i++)
            {
                _now = _now.AddSeconds(1);
                _timer?.Fire();
            }
        }

        private sealed class ManualTimer(Action callback) : ITimer
        {
            private bool _disposed;
            internal void Fire() { if (!_disposed) callback(); }
            public void Dispose() => _disposed = true;
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
            public bool Change(TimeSpan dueTime, TimeSpan period) => throw new NotSupportedException();
        }
    }
}
