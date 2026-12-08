using DeskBox.Contracts;
using System.Text.Json;

namespace DeskBox.Services;

/// <summary>Shares the town's server-verified test-account eligibility with gated features.</summary>
internal sealed class GrayTestAccessService : IDisposable
{
    private readonly object _gate = new();
    private readonly IAuthSession _auth;
    private readonly IAuthenticatedAccountApi _api;
    private readonly TimeProvider _time;
    private ITimer? _timer;
    private CancellationTokenSource? _request;
    private Task? _refresh;
    private string? _observedUser;
    private string? _grantedUser;
    private long _generation;
    private bool _started, _disposed;

    internal GrayTestAccessService(IAuthSession auth, IAuthenticatedAccountApi api, TimeProvider? time = null)
    {
        _auth = auth;
        _api = api;
        _time = time ?? TimeProvider.System;
        _observedUser = AuthenticatedUserId;
        _auth.SessionChanged += OnSessionChanged;
    }

    private string? AuthenticatedUserId => _auth.IsAuthenticated ? _auth.CurrentUser?.Id : null;

    internal bool IsAllowed
    {
        get
        {
            lock (_gate)
                return !_disposed && _grantedUser is not null &&
                    string.Equals(_grantedUser, AuthenticatedUserId, StringComparison.Ordinal);
        }
    }

    internal event Action? Changed;

    internal void Start()
    {
        lock (_gate)
        {
            if (_disposed || _started) return;
            _started = true;
            _timer = _time.CreateTimer(_ => _ = RefreshAsync(), null,
                TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(60));
        }
        _ = RefreshAsync();
    }

    internal Task RefreshAsync()
    {
        CancellationTokenSource request;
        TaskCompletionSource completion;
        string userId;
        long generation;
        bool changed = false;
        lock (_gate)
        {
            if (_disposed) return Task.CompletedTask;
            string? currentUser = AuthenticatedUserId;
            if (string.IsNullOrWhiteSpace(currentUser))
            {
                changed = _grantedUser is not null;
                _grantedUser = null;
                request = null!;
                completion = null!;
                userId = string.Empty;
                generation = _generation;
            }
            else
            {
                if (_refresh is { IsCompleted: false }) return _refresh;
                userId = currentUser;
                generation = _generation;
                request = new CancellationTokenSource(TimeSpan.FromSeconds(8), _time);
                _request = request;
                completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                _refresh = completion.Task;
            }
        }
        if (changed) Changed?.Invoke();
        if (request is null) return Task.CompletedTask;
        _ = CompleteRefreshAsync(userId, generation, request, completion);
        return completion.Task;
    }

    private async Task CompleteRefreshAsync(string userId, long generation,
        CancellationTokenSource request, TaskCompletionSource completion)
    {
        bool allowed = false;
        try
        {
            using HttpResponseMessage response = await _api.SendAsync(HttpMethod.Get,
                "../../v2/town/world.php", null, null, request.Token).WaitAsync(request.Token).ConfigureAwait(false);
            if (response.IsSuccessStatusCode)
            {
                using JsonDocument body = JsonDocument.Parse(
                    await response.Content.ReadAsStringAsync(request.Token).ConfigureAwait(false));
                JsonElement root = body.RootElement;
                allowed = root.ValueKind == JsonValueKind.Object &&
                    root.TryGetProperty("enabled", out JsonElement enabled) && enabled.ValueKind == JsonValueKind.True &&
                    root.TryGetProperty("graylisted", out JsonElement graylisted) && graylisted.ValueKind == JsonValueKind.True &&
                    root.TryGetProperty("account_id", out JsonElement account) && account.ValueKind == JsonValueKind.String &&
                    string.Equals(account.GetString(), userId, StringComparison.Ordinal);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            App.Log($"[GrayTestAccess] Eligibility check failed: {ex.GetType().Name}");
        }

        bool changed = false;
        lock (_gate)
        {
            if (!_disposed && generation == _generation && ReferenceEquals(_request, request) &&
                string.Equals(AuthenticatedUserId, userId, StringComparison.Ordinal))
            {
                string? next = allowed && !request.IsCancellationRequested ? userId : null;
                changed = !string.Equals(_grantedUser, next, StringComparison.Ordinal);
                _grantedUser = next;
                _request = null;
            }
        }
        request.Dispose();
        try { if (changed) Changed?.Invoke(); }
        finally { completion.TrySetResult(); }
    }

    private void OnSessionChanged()
    {
        CancellationTokenSource? request;
        bool restart;
        lock (_gate)
        {
            if (_disposed) return;
            string? currentUser = AuthenticatedUserId;
            // A token renewal can occur inside the eligibility request itself. Keep the
            // current grant and let that request finish when the account has not changed.
            if (string.Equals(_observedUser, currentUser, StringComparison.Ordinal)) return;
            _observedUser = currentUser;
            _generation++;
            _grantedUser = null;
            request = _request;
            _request = null;
            _refresh = null;
            restart = _started;
        }
        Cancel(request);
        Changed?.Invoke();
        if (restart) _ = RefreshAsync();
    }

    private static void Cancel(CancellationTokenSource? request)
    {
        try { request?.Cancel(); }
        catch (ObjectDisposedException) { }
    }

    public void Dispose()
    {
        CancellationTokenSource? request;
        ITimer? timer;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            _generation++;
            _grantedUser = null;
            request = _request;
            _request = null;
            timer = _timer;
            _timer = null;
        }
        _auth.SessionChanged -= OnSessionChanged;
        timer?.Dispose();
        Cancel(request);
    }
}
