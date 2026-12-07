using DeskBox.Contracts;

namespace DeskBox.Services;

/// <summary>Application-lifetime FIFO submissions; widget animations never block the worker.</summary>
internal sealed class TreeFruitPickQueue : IAsyncDisposable
{
    private readonly IAuthSession _auth;
    private readonly FruitService _fruit;
    private readonly Func<CancellationToken, Task<bool>> _sync;
    private readonly object _gate = new();
    private readonly Queue<Request> _queue = new();
    private readonly HashSet<(long Session, string Fruit)> _pending = [];
    private CancellationTokenSource _session = new();
    private Task _worker = Task.CompletedTask;
    private bool _running;
    private bool _disposed;
    private long _version;

    internal TreeFruitPickQueue(IAuthSession auth, FruitService fruit,
        Func<CancellationToken, Task<bool>> sync)
    {
        _auth = auth;
        _fruit = fruit;
        _sync = sync;
        _auth.SessionChanged += SessionChanged;
    }

    internal event Action? Changed;
    internal long SessionVersion { get { lock (_gate) return _version; } }
    internal bool IsPending(string fruitId)
    {
        lock (_gate) return _pending.Contains((_version, fruitId));
    }

    internal bool TryEnqueue(FruitOnTreeGroup group,
        out Task<(bool Success, string FruitId, long Quantity)> completion)
    {
        completion = Task.FromResult((false, string.Empty, 0L));
        lock (_gate)
        {
            string? owner = _auth.CurrentUser?.Id;
            if (_disposed || !_auth.IsAuthenticated || owner is null || group.Id < 1 ||
                !_fruit.OnTreeGroups.Any(item => item.Id == group.Id && item.FruitId == group.FruitId) ||
                !_pending.Add((_version, group.FruitId))) return false;
            var request = new Request(group.Id, group.FruitId, owner, _version, _session.Token);
            completion = request.Completion.Task;
            _queue.Enqueue(request);
            if (!_running)
            {
                _running = true;
                _worker = Task.Run(DrainAsync);
            }
        }
        Changed?.Invoke();
        return true;
    }

    private bool IsCurrent(Request request)
    {
        lock (_gate) return !_disposed && request.Session == _version &&
            !request.Token.IsCancellationRequested && _auth.CurrentUser?.Id == request.Owner;
    }

    private async Task DrainAsync()
    {
        while (true)
        {
            Request request;
            lock (_gate)
            {
                if (!_queue.TryDequeue(out request!)) { _running = false; return; }
            }
            (bool Success, string FruitId, long Quantity) result = (false, string.Empty, 0);
            try
            {
                if (IsCurrent(request) && await _sync(request.Token).ConfigureAwait(false) && IsCurrent(request))
                {
                    result = await _fruit.PickAsync(request.Id, request.Fruit, request.Token).ConfigureAwait(false);
                    if (result.Success && IsCurrent(request))
                    {
                        // Reconciliation failure must not turn an acknowledged harvest into a failed one.
                        try { await _sync(request.Token).ConfigureAwait(false); }
                        catch (Exception ex) { App.Log($"[Tree] Post-harvest sync failed: {ex.GetType().Name}"); }
                    }
                }
            }
            catch (Exception ex)
            {
                App.Log($"[Tree] Queued fruit pick failed: {ex.GetType().Name}");
            }
            finally
            {
                lock (_gate) _pending.Remove((request.Session, request.Fruit));
                request.Completion.TrySetResult(result);
                Changed?.Invoke();
            }
        }
    }

    private void SessionChanged()
    {
        CancellationTokenSource previous;
        lock (_gate)
        {
            if (_disposed) return;
            _version++;
            previous = _session;
            _session = new();
        }
        previous.Cancel();
        previous.Dispose();
        Changed?.Invoke();
    }

    public async ValueTask DisposeAsync()
    {
        Task worker;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            worker = _worker;
        }
        _auth.SessionChanged -= SessionChanged;
        _session.Cancel();
        await worker.ConfigureAwait(false);
        _session.Dispose();
    }

    private sealed record Request(long Id, string Fruit, string Owner, long Session, CancellationToken Token)
    {
        internal TaskCompletionSource<(bool Success, string FruitId, long Quantity)> Completion { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
}
