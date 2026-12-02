using DeskBox.Contracts;
using DeskBox.Features.ManagedStorage;
using DeskBox.Services;

namespace DeskBox.Tests;

public sealed class DesktopMappingSettingsTests
{
    [Fact]
    public async Task DesktopMapping_RoundTripsAndDoesNotBecomeADragOutAction()
    {
        string root = Path.Combine(Path.GetTempPath(), "DeskBox.Tests", Guid.NewGuid().ToString("N"));
        try
        {
            var settings = new SettingsService(root);
            var coordinator = new ManagedStorageSettingsCoordinator(settings);
            Assert.True(coordinator.SetManagedDropAction(ManagedDropActions.DesktopMap));
            await settings.SaveAsync();
            var restored = new SettingsService(root);
            await restored.LoadAsync();
            var restoredCoordinator = new ManagedStorageSettingsCoordinator(restored);
            Assert.Equal(ManagedDropActions.DesktopMap, restoredCoordinator.ReadManagedStoragePresentation().DropAction);
            var editor = new ManagedStorageSettingsViewModel(restoredCoordinator, key => key);
            Assert.Contains(editor.AvailableDropActionOptions, option => Equals(option.Value, ManagedDropActions.DesktopMap));
            Assert.DoesNotContain(editor.AvailableDragOutActionOptions, option => Equals(option.Value, ManagedDropActions.DesktopMap));
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, recursive: true); }
    }

    [Fact]
    public void DesktopMapping_DoesNotAcceptNestedOrNonDesktopSources()
    {
        var (desktop, _) = FileService.GetDesktopPaths();
        Assert.True(DesktopMappingService.IsDesktopChild(Path.Combine(desktop, "example.txt")));
        Assert.False(DesktopMappingService.IsDesktopChild(Path.Combine(desktop, "nested", "example.txt")));
        Assert.False(DesktopMappingService.IsDesktopChild(Path.Combine(Path.GetTempPath(), "example.txt")));
    }
}
