using DeskBox.Features.Search;

namespace DeskBox.Tests;

public sealed class SearchResumeQueryTests
{
    [Fact]
    public void ReplacingTheQueryRenewsItsExpiration()
    {
        var clock = new ManualClock();
        var resume = new SearchResumeQuery(clock);
        resume.Remember("  报表  ");
        clock.Minute = 2;
        Assert.Equal("报表", resume.Get());
        resume.Remember("会议");
        clock.Minute = 3;
        Assert.Equal("会议", resume.Get());
        clock.Minute = 5;
        Assert.Null(resume.Get());
    }

    [Theory]
    [InlineData("123456")]
    [InlineData("https://example.com/")]
    [InlineData("验证码 824159")]
    [InlineData("Password example")]
    public void PrivateInputClearsThePreviousQuery(string input)
    {
        var resume = new SearchResumeQuery();
        resume.Remember("report");
        resume.Remember(input);
        Assert.Null(resume.Get());
    }

    private sealed class ManualClock : TimeProvider
    {
        public int Minute { get; set; }
        public override long TimestampFrequency => 1;
        public override long GetTimestamp() => Minute * 60L;
    }
}
