namespace DeskBox.ViewModels;

public partial class WidgetViewModel
{
    private void OnDesktopMappingsChanged()
    {
        if (_isDisposed) return;
        _dispatcherQueue.TryEnqueue(async () =>
        {
            if (_isDisposed || !IsInitialized || string.IsNullOrEmpty(CurrentFolderPath)) return;
            try { await ReloadFolderContentsAsync(CurrentFolderPath); }
            catch (Exception ex) { App.Log($"[DesktopMapping] Widget refresh failed: {ex.Message}"); }
        });
    }
}
