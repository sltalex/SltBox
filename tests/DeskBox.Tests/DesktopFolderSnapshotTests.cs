using DeskBox.Models;
using DeskBox.Services;
using DeskBox.ViewModels;

namespace DeskBox.Tests;

public sealed class DesktopFolderSnapshotTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void UnavailableDesktopKeepsReadableFilesAndOnlyItsOwnPreviousItems(bool userOffline)
    {
        const string user = @"C:\User";
        const string shared = @"C:\Public";
        string offline = userOffline ? user : shared;
        string readable = userOffline ? shared : user;
        var complete = new FolderEnumerationResult(FolderSnapshotStatus.SuccessWithItems,
            [Item(Path.Combine(readable, "Report.pdf")), Item(Path.Combine(readable, "Report.xlsx"))]);
        var partial = new FolderEnumerationResult(FolderSnapshotStatus.Partial,
            [Item(Path.Combine(offline, "incomplete.txt"))]);
        var remembered = Item(Path.Combine(offline, "remembered.txt"));

        var snapshot = DesktopFolderSnapshot.Combine(user, userOffline ? partial : complete,
            shared, userOffline ? complete : partial,
            [remembered, Item(@"C:\Other\unrelated.txt")]);

        Assert.Equal(1, snapshot.ReadableRootCount);
        Assert.Equal(3, snapshot.Items.Count);
        Assert.Contains(remembered, snapshot.Items);
        Assert.DoesNotContain(snapshot.Items, item => item.Name is "incomplete" or "unrelated");
    }

    [Fact]
    public void RecoveryKeepsOfflineSlotsAndVisibleReorder()
    {
        var first = Item(@"C:\User\A.txt");
        var second = Item(@"C:\User\B.txt");
        var offline = Item(@"C:\Public\P.txt");
        WidgetItemConfig[] persisted =
        [
            new() { Path = first.Path, SortOrder = 0 },
            new() { Path = offline.Path, SortOrder = 1 },
            new() { Path = second.Path, SortOrder = 2 }
        ];

        var order = DesktopFolderSnapshot.RestoreMissingSlots([second, first], persisted);
        Assert.Equal([second.Path, offline.Path, first.Path], order);
        Assert.Equal([second, offline, first], WidgetManualOrderPolicy.Reconcile(
            new[] { first, second, offline }, order, persisted, item => item.Path));
    }

    [Fact]
    public async Task PartialEnumerationRetriesOnce()
    {
        int calls = 0;
        Task<FolderEnumerationResult> Read() => Task.FromResult(++calls == 1
            ? new FolderEnumerationResult(FolderSnapshotStatus.Partial, [])
            : new FolderEnumerationResult(FolderSnapshotStatus.SuccessEmpty, []));

        var result = await DesktopFolderSnapshot.ReadStableAsync(Read, CancellationToken.None);

        Assert.Equal(FolderSnapshotStatus.SuccessEmpty, result.Status);
        Assert.Equal(2, calls);
    }

    private static WidgetItem Item(string path) => new()
    {
        Path = path,
        Name = Path.GetFileNameWithoutExtension(path)
    };
}
