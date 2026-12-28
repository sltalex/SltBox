namespace DeskBox.Features.Search;

internal sealed class SearchResumeQuery(TimeProvider? clock = null)
{
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(3);
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly object _gate = new();
    private string? _query;
    private long _savedAt;
    private ITimer? _expiry;

    internal string? Get()
    {
        lock (_gate)
        {
            ExpireIfDue();
            return _query;
        }
    }

    internal void Remember(string query)
    {
        string value = query.Trim();
        lock (_gate)
        {
            if (!CanRemember(value))
            {
                ClearCore();
                return;
            }

            _query = value;
            _savedAt = _clock.GetTimestamp();
            _expiry ??= _clock.CreateTimer(_ => Expire(), null,
                Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
            _expiry.Change(Lifetime, Timeout.InfiniteTimeSpan);
        }
    }

    internal void Clear()
    {
        lock (_gate)
        {
            ClearCore();
        }
    }

    private void Expire()
    {
        lock (_gate)
        {
            ExpireIfDue();
        }
    }

    private void ExpireIfDue()
    {
        if (_query is not null && _clock.GetElapsedTime(_savedAt) >= Lifetime)
        {
            ClearCore();
        }
    }

    private void ClearCore()
    {
        _query = null;
        _expiry?.Dispose();
        _expiry = null;
    }

    private static bool CanRemember(string query) =>
        query.Length is > 0 and <= 512 &&
        !(query.Length is >= 4 and <= 8 && query.All(char.IsDigit)) &&
        !query.Contains("://", StringComparison.Ordinal) &&
        !query.Contains("密码", StringComparison.Ordinal) &&
        !query.Contains("验证码", StringComparison.Ordinal) &&
        !query.Contains("password", StringComparison.OrdinalIgnoreCase) &&
        !query.Contains("passcode", StringComparison.OrdinalIgnoreCase) &&
        !query.Contains("bearer ", StringComparison.OrdinalIgnoreCase) &&
        !query.Contains("otp:", StringComparison.OrdinalIgnoreCase) &&
        !query.Contains("token=", StringComparison.OrdinalIgnoreCase);
}
