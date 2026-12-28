using DeskBox.Models;
using DeskBox.Platform;
using DeskBox.Services;

namespace DeskBox.ViewModels;

internal sealed record DesktopFolderSnapshot(IReadOnlyList<WidgetItem> Items, int ReadableRootCount)
{
    internal static async Task<FolderEnumerationResult> ReadStableAsync(
        Func<Task<FolderEnumerationResult>> read,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        FolderEnumerationResult snapshot = await read().ConfigureAwait(false);
        if (snapshot.Status != FolderSnapshotStatus.Partial)
        {
            return snapshot;
        }

        await Task.Delay(120, cancellationToken).ConfigureAwait(false);
        return await read().ConfigureAwait(false);
    }

    internal static DesktopFolderSnapshot Combine(
        string userPath, FolderEnumerationResult user,
        string publicPath, FolderEnumerationResult shared,
        IReadOnlyList<WidgetItem> previous)
    {
        int readableRoots = 0;
        IEnumerable<WidgetItem> ItemsFor(string root, FolderEnumerationResult snapshot)
        {
            if (string.IsNullOrWhiteSpace(root))
            {
                return [];
            }

            if (FolderSnapshotStatusPolicy.IsSuccessful(snapshot.Status))
            {
                readableRoots++;
                return snapshot.Items;
            }

            return previous.Where(item => !string.IsNullOrWhiteSpace(item.Path) && string.Equals(
                Path.GetDirectoryName(item.Path), Path.TrimEndingDirectorySeparator(root),
                StringComparison.OrdinalIgnoreCase));
        }

        // The displayed name may omit the extension. Use the real name for deduplication.
        var items = ItemsFor(userPath, user).Concat(ItemsFor(publicPath, shared))
            .DistinctBy(item => Path.GetFileName(item.Path), StringComparer.OrdinalIgnoreCase)
            .OrderBy(item => !item.IsFolder)
            .ThenBy(item => item.Name, NaturalStringComparer.CurrentCultureIgnoreCase)
            .ToList();
        return new DesktopFolderSnapshot(items, readableRoots);
    }

    internal static List<string> RestoreMissingSlots(
        IEnumerable<WidgetItem> live,
        IReadOnlyList<WidgetItemConfig> persisted)
    {
        var visible = live.Select(item => item.Path).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var present = visible.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var merged = new List<string>(Math.Max(visible.Count, persisted.Count));
        int next = 0;
        foreach (string path in persisted.OrderBy(item => item.SortOrder).Select(item => item.Path)
                     .Where(path => !string.IsNullOrWhiteSpace(path)).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            merged.Add(present.Contains(path) ? visible[next++] : path);
        }

        for (; next < visible.Count; next++)
        {
            merged.Add(visible[next]);
        }

        return merged;
    }
}
