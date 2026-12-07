using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.Json;
using DeskBox.Contracts;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class TreeFruitPickQueueTests
{
    private static TaskCompletionSource Signal() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    [Fact]
    public async Task SlowFirstPickAcceptsLaterClicksImmediatelyAndSubmitsInOrder()
    {
        await using var test = new Fixture();
        await test.Fruit.RefreshAsync();
        var started = Signal();
        var release = Signal();
        test.Api.BeforePick = async (id, token) =>
        {
            if (id == 1) { started.TrySetResult(); await release.Task.WaitAsync(token); }
        };
        var groups = test.Fruit.OnTreeGroups;
        Assert.True(test.Queue.TryEnqueue(groups[0], out var first));
        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.True(test.Queue.TryEnqueue(groups[1], out var second));
        Assert.True(test.Queue.TryEnqueue(groups[2], out var third));
        Assert.False(test.Queue.TryEnqueue(groups[0], out _));
        Assert.False(first.IsCompleted);
        Assert.False(second.IsCompleted);
        Assert.False(third.IsCompleted);
        Assert.True(test.Queue.IsPending("apple"));
        Assert.True(test.Queue.IsPending("banana"));
        Assert.True(test.Queue.IsPending("pear"));
        Assert.Equal([1L], test.Api.Picks.Select(item => item.Id));
        release.SetResult();
        var results = await Task.WhenAll(first, second, third).WaitAsync(TimeSpan.FromSeconds(5));
        Assert.All(results, item => Assert.True(item.Success));
        Assert.Equal([1L, 2L, 3L], test.Api.Picks.Select(item => item.Id));
        Assert.Empty(test.Fruit.OnTreeGroups);
        Assert.Equal(3, test.Fruit.Inventory.Sum(item => item.Quantity));
        Assert.False(test.Queue.IsPending("pear"));
    }

    [Fact]
    public async Task LostResponseDoesNotBlockNextPickAndRetryKeepsOperationId()
    {
        await using var test = new Fixture();
        await test.Fruit.RefreshAsync();
        int attempts = 0;
        test.Api.BeforePick = (id, _) => id == 1 && Interlocked.Increment(ref attempts) == 1
            ? Task.FromException(new HttpRequestException("Lost response")) : Task.CompletedTask;
        var groups = test.Fruit.OnTreeGroups;
        Assert.True(test.Queue.TryEnqueue(groups[0], out var first));
        Assert.True(test.Queue.TryEnqueue(groups[1], out var second));
        Assert.False((await first.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.True((await second.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.False(test.Queue.IsPending("apple"));
        Assert.True(test.Queue.TryEnqueue(test.Fruit.OnTreeGroups.First(g => g.Id == 1), out var retry));
        Assert.True((await retry.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        var requests = test.Api.Picks.ToArray();
        Assert.Equal([1L, 2L, 1L], requests.Select(item => item.Id));
        Assert.Equal(requests[0].Operation, requests[2].Operation);
    }

    [Fact]
    public async Task AccountSwitchCancelsOldQueuedPicksBeforeTheyCanReachTheServer()
    {
        var started = Signal();
        var release = Signal();
        await using var test = new Fixture(async token =>
        {
            started.TrySetResult();
            await release.Task.WaitAsync(token);
            return true;
        });
        await test.Fruit.RefreshAsync();
        var groups = test.Fruit.OnTreeGroups;
        Assert.True(test.Queue.TryEnqueue(groups[0], out var first));
        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.True(test.Queue.TryEnqueue(groups[1], out var second));
        long version = test.Queue.SessionVersion;
        test.Auth.ChangeAccount();
        Assert.NotEqual(version, test.Queue.SessionVersion);
        Assert.False(test.Queue.IsPending("apple"));
        Assert.False((await first.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.False((await second.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.Empty(test.Api.Picks);
    }

    [Fact]
    public async Task FailedPreSyncReleasesFruitAndLaterRequestsCanContinue()
    {
        int syncs = 0;
        await using var test = new Fixture(_ => Task.FromResult(Interlocked.Increment(ref syncs) > 1));
        await test.Fruit.RefreshAsync();
        var groups = test.Fruit.OnTreeGroups;
        Assert.True(test.Queue.TryEnqueue(groups[0], out var first));
        Assert.True(test.Queue.TryEnqueue(groups[1], out var second));
        Assert.False((await first.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.True((await second.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.Equal([2L], test.Api.Picks.Select(item => item.Id));
        Assert.False(test.Queue.IsPending("apple"));
    }

    [Fact]
    public async Task FailedPostSyncPreservesAcknowledgedRewardAndDoesNotStopQueue()
    {
        int syncs = 0;
        await using var test = new Fixture(_ => Interlocked.Increment(ref syncs) == 2
            ? Task.FromException<bool>(new HttpRequestException("Sync unavailable")) : Task.FromResult(true));
        await test.Fruit.RefreshAsync();
        var groups = test.Fruit.OnTreeGroups;
        Assert.True(test.Queue.TryEnqueue(groups[0], out var first));
        Assert.True(test.Queue.TryEnqueue(groups[1], out var second));
        Assert.True((await first.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.True((await second.WaitAsync(TimeSpan.FromSeconds(5))).Success);
        Assert.Equal(2, test.Fruit.Inventory.Sum(item => item.Quantity));
    }

    private sealed class Fixture : IAsyncDisposable
    {
        internal FakeAuth Auth { get; } = new();
        internal FakeApi Api { get; } = new();
        internal FruitService Fruit { get; }
        internal TreeFruitPickQueue Queue { get; }
        internal Fixture(Func<CancellationToken, Task<bool>>? sync = null)
        {
            Fruit = new(Auth, Api);
            Queue = new(Auth, Fruit, sync ?? (_ => Task.FromResult(true)));
        }
        public async ValueTask DisposeAsync()
        {
            await Queue.DisposeAsync();
            await Fruit.DisposeAsync();
        }
    }

    private sealed class FakeAuth : IAuthSession
    {
        public event Action? SessionChanged;
        public bool IsAuthenticated => true;
        public AuthUser? CurrentUser { get; private set; } = new("fruit-queue-" + Guid.NewGuid().ToString("N"), "Queue");
        internal void ChangeAccount()
        {
            CurrentUser = new("fruit-queue-" + Guid.NewGuid().ToString("N"), "Queue");
            SessionChanged?.Invoke();
        }
        public Task<AuthUser> RegisterAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AuthUser> SignInAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task RefreshAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task RestoreAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SignOutAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
    }

    private sealed class FakeApi : IAuthenticatedAccountApi
    {
        private readonly object _gate = new();
        private readonly Dictionary<long, string> _tree = new() { [1] = "apple", [2] = "banana", [3] = "pear" };
        private readonly List<string> _inventory = [];
        internal ConcurrentQueue<(long Id, string Operation)> Picks { get; } = new();
        internal Func<long, CancellationToken, Task>? BeforePick { get; set; }
        public async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, byte[]? body,
            string? contentEncoding, CancellationToken cancellationToken = default)
        {
            string json;
            if (path.EndsWith("pick.php", StringComparison.Ordinal))
            {
                using var document = JsonDocument.Parse(body!);
                long id = document.RootElement.GetProperty("pending_id").GetInt64();
                string fruit = document.RootElement.GetProperty("fruit_id").GetString()!;
                Picks.Enqueue((id, document.RootElement.GetProperty("operation_id").GetString()!));
                if (BeforePick is { } before) await before(id, cancellationToken);
                lock (_gate) { _tree.Remove(id); _inventory.Add(fruit); }
                json = $$"""{"fruit_id":"{{fruit}}","quantity":1}""";
            }
            else if (path.EndsWith("catalog.php", StringComparison.Ordinal)) json = """{"items":[]}""";
            else
            {
                lock (_gate)
                {
                    string onTree = string.Join(',', _tree.Select(item => $$"""{"id":{{item.Key}},"fruit_id":"{{item.Value}}"}"""));
                    string inventory = string.Join(',', _inventory.Select(fruit => $$"""{"fruit_id":"{{fruit}}","quantity":1,"discovered":true}"""));
                    json = $$"""{"inventory":[{{inventory}}],"on_tree":[{{onTree}}]}""";
                }
            }
            return new(HttpStatusCode.OK) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
        }
    }
}
