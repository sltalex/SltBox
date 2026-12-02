using DeskBox.Contracts;
using DeskBox.Services;
using System.Net;

namespace DeskBox.Tests;

public sealed class GrayTestAccessServiceTests
{
    [Fact]
    public async Task AnonymousAccountNeverRequestsOrReceivesAccess()
    {
        var auth = new TestAuth(null);
        var api = new TestApi();
        using var access = new GrayTestAccessService(auth, api);
        await access.RefreshAsync();
        Assert.False(access.IsAllowed);
        Assert.Equal(0, api.Requests);
    }

    [Fact]
    public async Task OnlyAnExplicitGrantForTheCurrentAccountAllowsAccess()
    {
        var auth = new TestAuth("alice");
        var api = new TestApi { Send = _ => Task.FromResult(Grant("alice")) };
        using var access = new GrayTestAccessService(auth, api);
        int changes = 0;
        access.Changed += () => changes++;
        Assert.False(access.IsAllowed);
        await access.RefreshAsync();
        Assert.True(access.IsAllowed);
        Assert.Equal(1, changes);
        await access.RefreshAsync();
        Assert.Equal(1, changes);
        auth.Switch("bob");
        Assert.False(access.IsAllowed);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("[]")]
    [InlineData("not json")]
    [InlineData("{\"enabled\":true,\"account_id\":\"alice\"}")]
    [InlineData("{\"enabled\":false,\"graylisted\":true,\"account_id\":\"alice\"}")]
    [InlineData("{\"enabled\":true,\"graylisted\":false,\"account_id\":\"alice\"}")]
    [InlineData("{\"enabled\":true,\"graylisted\":\"true\",\"account_id\":\"alice\"}")]
    [InlineData("{\"enabled\":true,\"graylisted\":true,\"account_id\":\"bob\"}")]
    public async Task MissingInvalidOrOtherAccountEligibilityFailsClosed(string json)
    {
        var api = new TestApi { Send = _ => Task.FromResult(Response(HttpStatusCode.OK, json)) };
        using var access = new GrayTestAccessService(new TestAuth("alice"), api);
        await access.RefreshAsync();
        Assert.False(access.IsAllowed);
    }

    [Theory]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.ServiceUnavailable)]
    public async Task ServerDenialRevokesAnEarlierGrant(HttpStatusCode failure)
    {
        var api = new TestApi { Send = _ => Task.FromResult(Grant("alice")) };
        using var access = new GrayTestAccessService(new TestAuth("alice"), api);
        await access.RefreshAsync();
        Assert.True(access.IsAllowed);
        api.Send = _ => Task.FromResult(Response(failure, "{}"));
        await access.RefreshAsync();
        Assert.False(access.IsAllowed);
    }

    [Fact]
    public async Task NetworkFailureRevokesAnEarlierGrant()
    {
        var api = new TestApi { Send = _ => Task.FromResult(Grant("alice")) };
        using var access = new GrayTestAccessService(new TestAuth("alice"), api);
        await access.RefreshAsync();
        api.Send = _ => throw new HttpRequestException("offline");
        await access.RefreshAsync();
        Assert.False(access.IsAllowed);
    }

    [Theory]
    [InlineData("bob")]
    [InlineData("alice")]
    public async Task OldAccountResponseCannotRegrantAfterASessionChange(string nextAccount)
    {
        var auth = new TestAuth("alice");
        var delayed = new TaskCompletionSource<HttpResponseMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
        CancellationToken oldToken = default;
        var api = new TestApi { Send = token => { oldToken = token; return delayed.Task; } };
        using var access = new GrayTestAccessService(auth, api);
        Task request = access.RefreshAsync();
        Assert.Same(request, access.RefreshAsync());
        Assert.Equal(1, api.Requests);
        auth.Switch(null);
        auth.Switch(nextAccount);
        Assert.True(oldToken.IsCancellationRequested);
        delayed.SetResult(Grant("alice"));
        await request;
        Assert.False(access.IsAllowed);
        api.Send = _ => Task.FromResult(Grant(nextAccount));
        await access.RefreshAsync();
        Assert.True(access.IsAllowed);
    }

    [Fact]
    public async Task TimeoutFailsClosedAndAllowsALaterRetry()
    {
        var time = new ManualTime();
        var delayed = new TaskCompletionSource<HttpResponseMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
        var api = new TestApi { Send = _ => delayed.Task };
        using var access = new GrayTestAccessService(new TestAuth("alice"), api, time);
        Task request = access.RefreshAsync();
        time.Advance(TimeSpan.FromSeconds(8));
        await request.WaitAsync(TimeSpan.FromSeconds(2));
        Assert.False(access.IsAllowed);
        delayed.SetResult(Response(HttpStatusCode.Forbidden, "{}"));
        api.Send = _ => Task.FromResult(Grant("alice"));
        await access.RefreshAsync();
        Assert.True(access.IsAllowed);
    }

    [Fact]
    public async Task StartRechecksPeriodicallyAndAfterLoginAndDisposeStopsChecks()
    {
        var time = new ManualTime();
        var auth = new TestAuth(null);
        var api = new TestApi { Send = _ => Task.FromResult(Grant("alice")) };
        var access = new GrayTestAccessService(auth, api, time);
        access.Start();
        auth.Switch("alice");
        await access.RefreshAsync();
        Assert.True(access.IsAllowed);
        api.Send = _ => Task.FromResult(Response(HttpStatusCode.Forbidden, "{}"));
        time.Advance(TimeSpan.FromSeconds(60));
        await access.RefreshAsync();
        Assert.False(access.IsAllowed);
        int requests = api.Requests;
        access.Dispose();
        time.Advance(TimeSpan.FromSeconds(60));
        auth.Switch("bob");
        await access.RefreshAsync();
        Assert.Equal(requests, api.Requests);
    }

    private static HttpResponseMessage Grant(string user) => Response(HttpStatusCode.OK,
        "{\"enabled\":true,\"graylisted\":true,\"account_id\":\"" + user + "\"}");

    private static HttpResponseMessage Response(HttpStatusCode status, string json) => new(status)
        { Content = new StringContent(json) };

    private sealed class TestApi : IAuthenticatedAccountApi
    {
        internal int Requests;
        internal Func<CancellationToken, Task<HttpResponseMessage>> Send = _ => throw new InvalidOperationException("Unexpected request");
        public Task<HttpResponseMessage> SendAsync(HttpMethod method, string relativePath, byte[]? jsonBody,
            string? contentEncoding, CancellationToken cancellationToken = default)
        {
            Assert.Equal(HttpMethod.Get, method);
            Assert.Equal("../../v2/town/world.php", relativePath);
            Assert.Null(jsonBody);
            Requests++;
            return Send(cancellationToken);
        }
    }

    private sealed class TestAuth(string? user) : IAuthSession
    {
        public event Action? SessionChanged;
        public bool IsAuthenticated => CurrentUser is not null;
        public AuthUser? CurrentUser { get; private set; } = user is null ? null : new(user, user);
        internal void Switch(string? userId) { CurrentUser = userId is null ? null : new(userId, userId); SessionChanged?.Invoke(); }
        public Task<AuthUser> RegisterAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AuthUser> SignInAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task RefreshAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task RestoreAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SignOutAsync(CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }

    private sealed class ManualTime : TimeProvider
    {
        private DateTimeOffset _now = DateTimeOffset.UnixEpoch;
        private readonly List<ManualTimer> _timers = [];
        public override DateTimeOffset GetUtcNow() => _now;
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new ManualTimer(() => callback(state), _now + dueTime, period);
            _timers.Add(timer);
            return timer;
        }
        internal void Advance(TimeSpan duration)
        {
            _now += duration;
            foreach (ManualTimer timer in _timers.ToArray()) timer.Fire(_now);
        }
        private sealed class ManualTimer(Action callback, DateTimeOffset due, TimeSpan period) : ITimer
        {
            private bool _disposed;
            internal void Fire(DateTimeOffset now)
            {
                if (_disposed || now < due) return;
                if (period == Timeout.InfiniteTimeSpan) _disposed = true;
                else due = now + period;
                callback();
            }
            public void Dispose() => _disposed = true;
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
            public bool Change(TimeSpan dueTime, TimeSpan nextPeriod) => throw new NotSupportedException();
        }
    }
}
