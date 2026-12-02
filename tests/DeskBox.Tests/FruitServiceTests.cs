using System.Net;
using System.Text;
using System.Text.Json;
using DeskBox.Contracts;
using DeskBox.Services;
using Microsoft.Extensions.DependencyInjection;

namespace DeskBox.Tests;

public sealed class FruitServiceTests
{
    [Fact]
    public async Task SuccessfulSaleRefreshesTheSharedCoinBalanceAndWallet()
    {
        string cache = Path.Combine(Path.GetTempPath(), "fruit-wallet-" + Guid.NewGuid().ToString("N"));
        var auth = new FakeAuth("fruit-wallet-" + Guid.NewGuid().ToString("N"));
        long coins = 100;
        bool sold = false;
        var api = new FakeApi((_, path) =>
        {
            if (path.EndsWith("fruit/sell.php", StringComparison.Ordinal))
            {
                sold = true;
                coins += 36;
                return Response(HttpStatusCode.OK, """{"fruit_id":"apple","quantity":2,"total":36}""");
            }
            if (path.EndsWith("aquarium/catalog.php", StringComparison.Ordinal))
                return Response(HttpStatusCode.OK, """{"catalog_version":1,"items":[]}""");
            if (path.EndsWith("aquarium/state.php", StringComparison.Ordinal))
                return Response(HttpStatusCode.OK, $$"""
                    {"initialized":true,"coins":{{coins}},"scene_version":0,"inventory":[],"scene":[],
                     "wallet":{{(sold ? "[{\"id\":\"sale-1\",\"delta\":36,\"balance\":136,\"reason\":\"fruit_atlas_sale\",\"item_id\":\"apple\",\"created_at\":\"2026-12-01\"}]" : "[]")}}
                    }
                    """);
            return path.EndsWith("catalog.php", StringComparison.Ordinal)
                ? Response(HttpStatusCode.OK, """{"items":[]}""")
                : Response(HttpStatusCode.OK, """{"inventory":[],"on_tree":[],"sale_history":{}}""");
        });
        var services = new ServiceCollection().AddDeskBoxServices();
        services.AddSingleton<IAuthSession>(auth);
        services.AddSingleton<IAuthenticatedAccountApi>(api);
        services.AddSingleton(_ => new AquariumService(auth, api, cache));
        try
        {
            await using var provider = services.BuildServiceProvider();
            var wallet = provider.GetRequiredService<AquariumService>();
            var fruit = provider.GetRequiredService<FruitService>();
            Assert.True(await wallet.RefreshAsync());
            Assert.Equal(100, wallet.State!.Coins);
            int notifications = 0;
            wallet.Changed += () => notifications++;

            Assert.True(await fruit.SellAsync("apple", 2));

            Assert.Equal(136, wallet.State!.Coins);
            Assert.Equal(36, Assert.Single(wallet.State.Wallet).Delta);
            Assert.True(notifications > 0);
        }
        finally { if (Directory.Exists(cache)) Directory.Delete(cache, recursive: true); }
    }

    [Fact]
    public async Task SaleUsesQuantityFieldExpectedByFruitEndpoint()
    {
        var auth = new FakeAuth("fruit-sale-contract");
        var api = new FakeApi((_, path, body) =>
        {
            if (path.EndsWith("sell.php", StringComparison.Ordinal))
            {
                using JsonDocument request = JsonDocument.Parse(body!);
                return request.RootElement.TryGetProperty("quantity", out JsonElement quantity) &&
                    quantity.TryGetInt32(out int count) && count == 1
                        ? Response(HttpStatusCode.OK, "{}")
                        : Response(HttpStatusCode.BadRequest, "{\"code\":\"invalid_fruit_sale\"}");
            }
            return path.EndsWith("catalog.php", StringComparison.Ordinal)
                ? Response(HttpStatusCode.OK, "{\"items\":[]}")
                : Response(HttpStatusCode.OK, "{\"inventory\":[],\"on_tree\":[],\"sale_history\":{}}");
        });
        await using var service = new FruitService(auth, api);

        Assert.True(await service.SellAsync("banana", 1));
    }

    [Fact]
    public async Task FailedSaleAndPickRetryWithTheirOriginalOperationIds()
    {
        var auth = new FakeAuth("fruit-retry");
        var api = new FakeApi((_, path) => path.EndsWith("sell.php", StringComparison.Ordinal)
            || path.EndsWith("pick.php", StringComparison.Ordinal)
                ? Response(HttpStatusCode.ServiceUnavailable, "{}")
                : Response(HttpStatusCode.OK, "{}"));
        await using var service = new FruitService(auth, api);

        Assert.False(await service.SellAsync("apple", 2));
        Assert.False(await service.SellAsync("apple", 2));
        Assert.False((await service.PickAsync(42, "apple")).Success);
        Assert.False((await service.PickAsync(42, "apple")).Success);

        Assert.Equal(4, api.Bodies.Count);
        Assert.Equal(Operation(api.Bodies[0]), Operation(api.Bodies[1]));
        Assert.Equal(Operation(api.Bodies[2]), Operation(api.Bodies[3]));
    }

    [Fact]
    public async Task ResponseForPreviousAccountCannotReplaceCurrentFruitState()
    {
        var auth = new FakeAuth("account-a");
        var api = new FakeApi((_, path) =>
        {
            if (path.EndsWith("catalog.php", StringComparison.Ordinal))
                return Response(HttpStatusCode.OK, "{\"items\":[]}");
            auth.ChangeSilently("account-b");
            return Response(HttpStatusCode.OK,
                "{\"inventory\":[{\"fruit_id\":\"apple\",\"quantity\":3,\"discovered\":true}],\"history\":{\"apple\":[{\"day\":\"2026-10-22\",\"price\":18}]},\"on_tree\":[]}");
        });
        await using var service = new FruitService(auth, api);

        Assert.False(await service.RefreshAsync());
        Assert.Empty(service.Inventory);
        Assert.Empty(service.PriceHistory);
        Assert.Empty(service.SalePriceHistory);
    }

    [Fact]
    public async Task LostPickResponseRetainsOperationAcrossServiceRestart()
    {
        var auth = new FakeAuth("pick-restart-" + Guid.NewGuid().ToString("N"));
        var api = new FakeApi((_, path) => path.EndsWith("pick.php", StringComparison.Ordinal)
            ? throw new HttpRequestException("response lost") : Response(HttpStatusCode.OK, "{}"));
        await using (var first = new FruitService(auth, api))
            await Assert.ThrowsAsync<HttpRequestException>(() => first.PickAsync(91, "apple"));
        await using (var second = new FruitService(auth, api))
            await Assert.ThrowsAsync<HttpRequestException>(() => second.PickAsync(91, "apple"));
        Assert.Equal(Operation(api.Bodies[0]), Operation(api.Bodies[1]));
    }

    [Fact]
    public async Task WholeTypePickAcceptsLongQuantityAndKeepsOtherTreeTypes()
    {
        var auth = new FakeAuth("pick-long-" + Guid.NewGuid().ToString("N"));
        bool picked = false;
        var api = new FakeApi((_, path) =>
        {
            if (path.EndsWith("pick.php", StringComparison.Ordinal))
            {
                picked = true;
                return Response(HttpStatusCode.OK, """{"fruit_id":"apple","quantity":3000000000}""");
            }
            if (path.EndsWith("catalog.php", StringComparison.Ordinal))
                return Response(HttpStatusCode.OK, """{"items":[]}""");
            return Response(HttpStatusCode.OK, picked
                ? """{"inventory":[{"fruit_id":"apple","quantity":3000000000,"discovered":true}],"on_tree":[{"id":3,"fruit_id":"pear"}]}"""
                : """{"inventory":[],"on_tree":[{"id":1,"fruit_id":"apple"},{"id":2,"fruit_id":"apple"},{"id":3,"fruit_id":"pear"}]}""");
        });
        await using var service = new FruitService(auth, api);
        Assert.True(await service.RefreshAsync());
        var result = await service.PickAsync(1, "apple");
        Assert.True(result.Success);
        Assert.Equal(3_000_000_000L, result.Quantity);
        Assert.Equal("pear", Assert.Single(service.OnTreeGroups).FruitId);
        Assert.Equal(3_000_000_000L, Assert.Single(service.Inventory).Quantity);
    }

    private static string Operation(byte[] body)
    {
        using JsonDocument json = JsonDocument.Parse(body);
        return json.RootElement.GetProperty("operation_id").GetString()!;
    }

    private static HttpResponseMessage Response(HttpStatusCode code, string json) => new(code)
    {
        Content = new StringContent(json, Encoding.UTF8, "application/json")
    };

    private sealed class FakeAuth(string id) : IAuthSession
    {
        public event Action? SessionChanged;
        public bool IsAuthenticated => CurrentUser is not null;
        public AuthUser? CurrentUser { get; private set; } = new(id, "Fruit");
        internal void ChangeSilently(string nextId) => CurrentUser = new(nextId, "Fruit");
        public Task<AuthUser> RegisterAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AuthUser> SignInAsync(string username, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task RefreshAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task RestoreAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SignOutAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
    }

    private sealed class FakeApi(Func<HttpMethod, string, byte[]?, HttpResponseMessage> respond) : IAuthenticatedAccountApi
    {
        internal FakeApi(Func<HttpMethod, string, HttpResponseMessage> respond)
            : this((method, path, _) => respond(method, path)) { }

        internal List<byte[]> Bodies { get; } = [];
        public Task<HttpResponseMessage> SendAsync(HttpMethod method, string relativePath, byte[]? jsonBody,
            string? contentEncoding, CancellationToken cancellationToken = default)
        {
            if (jsonBody is not null) Bodies.Add(jsonBody);
            return Task.FromResult(respond(method, relativePath, jsonBody));
        }
    }
}
