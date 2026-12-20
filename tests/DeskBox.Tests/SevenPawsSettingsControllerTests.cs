using System.Text.Json.Nodes;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class SevenPawsSettingsControllerTests
{
    private static JsonObject Snapshot(string session = "a", string account = "one") => new()
    {
        ["box_session"] = session, ["connected"] = true, ["message"] = "已同步", ["server_time"] = 1000L,
        ["me"] = new JsonObject { ["user_id"] = account, ["revision"] = 2, ["outfit"] = new JsonObject { ["coat"] = "orange" } }
    };

    [Theory]
    [InlineData("profile", "{\"name\":\"中文小猫\",\"revision\":2,\"outfit\":{\"coat\":\"orange\"}}")]
    [InlineData("browse", "{\"search\":\"邻居\"}")]
    [InlineData("daily", "{}")]
    [InlineData("gift", "{\"target\":\"two\"}")]
    [InlineData("visit", "{\"target\":\"two\"}")]
    [InlineData("party_join", "{\"target\":\"two\"}")]
    [InlineData("focus", "{\"target\":\"two\"}")]
    [InlineData("wave", "{\"target\":\"two\"}")]
    [InlineData("highfive", "{\"target\":\"two\"}")]
    [InlineData("feed", "{}")]
    [InlineData("feed_fish", "{}")]
    [InlineData("play", "{}")]
    [InlineData("buy", "{\"item\":\"fish_meal\",\"currency\":\"account_coins\"}")]
    [InlineData("equip", "{\"slot\":\"effect\",\"item\":\"\"}")]
    [InlineData("configure_effect", "{\"item\":\"fireflies\",\"palette\":[\"#110022\",\"#330044\",\"#660088\",\"#9900bb\",\"#cc66dd\",\"#ffffff\"]}")]
    [InlineData("configure_effect", "{\"item\":\"hit_spark\",\"palette\":[]}")]
    [InlineData("celebrate", "{}")]
    [InlineData("session_end", "{\"session\":\"visit-one\"}")]
    public void NativeCommandsKeepArgumentsAndAwaitMatchingAcknowledgement(string action, string json)
    {
        JsonObject snapshot = Snapshot();
        var sent = new List<JsonObject>();
        var editor = new SevenPawsSettingsController(() => snapshot, (command, session) => { Assert.Equal("a", session); sent.Add(command); }, _ => { });
        editor.Refresh();
        var args = JsonNode.Parse(json)!.AsObject();
        editor.Send(action, args, "a");
        JsonObject command = Assert.Single(sent);
        Assert.Equal(action, command["action"]!.GetValue<string>());
        Assert.True(Guid.TryParseExact(command["operation_id"]!.GetValue<string>(), "N", out _));
        foreach (var argument in args) Assert.True(JsonNode.DeepEquals(argument.Value, command[argument.Key]));
        Assert.False(args.ContainsKey("operation_id"));
        Assert.Throws<InvalidOperationException>(() => editor.Send(action, args, "a"));
        snapshot["result_id"] = editor.Pending; editor.Refresh(); Assert.NotNull(editor.Pending);
        snapshot["settings_result_id"] = editor.Pending; snapshot["result_message"] = "有小猫饿了，吃点东西再聚会吧。";
        editor.Refresh(); Assert.Null(editor.Pending); Assert.Equal("已同步", editor.Status);
        Assert.Single(sent);
    }

    [Fact]
    public void AccountSwitchBetweenRefreshAndClickRejectsTheOldControl()
    {
        JsonObject snapshot = Snapshot();
        int submitted = 0;
        var editor = new SevenPawsSettingsController(() => snapshot, (_, _) => submitted++, _ => { });
        editor.Refresh(); editor.Send("gift", new JsonObject { ["target"] = "two" }, "a");
        snapshot = Snapshot("b", "two");
        Assert.Throws<InvalidOperationException>(() => editor.Send("gift", new JsonObject { ["target"] = "three" }, "a"));
        Assert.Equal("b", editor.Session); Assert.Null(editor.Pending); Assert.Equal(1, submitted);
        editor.Send("daily", null, "b"); Assert.Equal(2, submitted);
    }

    [Fact]
    public void DisconnectHidesOldSuccessAndRejectsWrites()
    {
        JsonObject snapshot = Snapshot();
        var editor = new SevenPawsSettingsController(() => snapshot, (_, _) => { }, _ => { });
        editor.Refresh(); editor.Send("daily", null, "a");
        snapshot["settings_result_id"] = editor.Pending; snapshot["result_message"] = "成功"; editor.Refresh();
        snapshot = new JsonObject { ["box_session"] = "a", ["connected"] = false, ["message"] = "网络已断开" };
        editor.Refresh(); Assert.False(editor.Connected); Assert.Null(editor.Pending);
        Assert.Equal("网络已断开", editor.Status);
        Assert.Throws<InvalidOperationException>(() => editor.Send("daily", null, "a"));
    }

    [Fact]
    public void FailedSubmissionCanBeRetriedButTimedOutSubmissionIsNeverAutomaticallyReplayed()
    {
        JsonObject snapshot = Snapshot();
        var now = DateTimeOffset.UtcNow; bool fail = true; int submitted = 0;
        var notices = new List<string>();
        var editor = new SevenPawsSettingsController(() => snapshot, (_, _) => { submitted++; if (fail) throw new IOException("写入失败"); }, notices.Add, () => now);
        editor.Refresh(); Assert.Throws<IOException>(() => editor.Send("daily", null, "a")); Assert.Null(editor.Pending);
        fail = false; editor.Send("daily", null, "a");
        now += TimeSpan.FromSeconds(121); editor.Refresh();
        Assert.Null(editor.Pending); Assert.Equal("已同步", editor.Status); Assert.Equal(2, submitted);
        Assert.Contains("超时", Assert.Single(notices));
        Assert.Equal(1121, editor.ServerNow);
    }

    [Fact]
    public void RefreshDoesNotSubmitAndDoesNotMutateSharedSnapshot()
    {
        JsonObject snapshot = Snapshot(); int submitted = 0;
        var editor = new SevenPawsSettingsController(() => snapshot, (_, _) => submitted++, _ => { });
        Assert.True(editor.Refresh()); Assert.False(editor.Refresh());
        editor.State["me"]!["user_id"] = "changed";
        Assert.Equal("one", snapshot["me"]!["user_id"]!.GetValue<string>());
        Assert.Equal(0, submitted);
    }

    [Fact]
    public void TemporaryDisconnectKeepsPendingCommandUntilTheServerAcknowledgesIt()
    {
        JsonObject snapshot = Snapshot(); int submitted = 0;
        var editor = new SevenPawsSettingsController(() => snapshot, (_, _) => submitted++, _ => { });
        editor.Refresh(); editor.Send("feed_fish", null, "a"); string? pending = editor.Pending;
        snapshot = new JsonObject { ["box_session"] = "a", ["connected"] = false, ["message"] = "断线" };
        editor.Refresh(); Assert.Equal(pending, editor.Pending);
        snapshot = Snapshot(); editor.Refresh();
        Assert.Throws<InvalidOperationException>(() => editor.Send("feed_fish", null, "a"));
        snapshot["settings_result_id"] = pending; editor.Refresh(); Assert.Null(editor.Pending); Assert.Equal(1, submitted);
    }

    [Fact]
    public void HeldFriendFeedingContinuesOnlyAfterSuccessWhileFoodAndHungerAllowIt()
    {
        JsonObject snapshot = Snapshot();
        snapshot["me"]!["coins"] = 9;
        snapshot["directory"] = new JsonArray(new JsonObject
        {
            ["user_id"] = "two", ["care"] = new JsonObject { ["hunger"] = 20 }
        });
        var editor = new SevenPawsSettingsController(() => snapshot, (_, _) => { }, _ => { });
        editor.Refresh();

        Assert.Null(editor.FeedFriendFishStopReason("two"));
        editor.Send("feed_friend_fish", new JsonObject { ["target"] = "two" }, "a");
        string id = editor.Pending!;
        Assert.Equal("请等待上一条鱼干喂食结果。", editor.FeedFriendFishStopReason("two"));

        snapshot["settings_result_id"] = id;
        snapshot["settings_result_message"] = "网络异常";
        editor.Refresh();
        Assert.False(editor.WasSettingsCommandSuccessful(id));
        Assert.Null(editor.FeedFriendFishStopReason("two"));

        editor.Send("feed_friend_fish", new JsonObject { ["target"] = "two" }, "a");
        id = editor.Pending!;
        snapshot["settings_result_id"] = id;
        snapshot["settings_result_message"] = "操作成功";
        snapshot["me"]!["coins"] = 6;
        snapshot["directory"]![0]!["care"]!["hunger"] = 30;
        editor.Refresh();
        Assert.True(editor.WasSettingsCommandSuccessful(id));
        Assert.Null(editor.FeedFriendFishStopReason("two"));

        snapshot["me"]!["coins"] = 0;
        editor.Refresh();
        Assert.Equal("鱼干不足，连续投喂已停止。", editor.FeedFriendFishStopReason("two"));
        snapshot["me"]!["coins"] = 6;
        snapshot["directory"]![0]!["care"]!["hunger"] = 100;
        editor.Refresh();
        Assert.Equal("对方的小猫已经吃饱啦", editor.FeedFriendFishStopReason("two"));
    }
}
