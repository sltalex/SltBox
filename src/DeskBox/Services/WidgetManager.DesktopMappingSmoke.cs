#if DEBUG
using DeskBox.ViewModels;

namespace DeskBox.Services;

public sealed partial class WidgetManager
{
    internal WidgetViewModel? GetDesktopMappingSmokeWidget(string id) =>
        _fileWidgets.TryGetValue(id, out var session) ? session.ViewModel : null;
}
#endif
