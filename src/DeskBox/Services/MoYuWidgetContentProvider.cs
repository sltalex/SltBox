using DeskBox.Contracts;
using DeskBox.Controls.WidgetContents;
using DeskBox.Models;

namespace DeskBox.Services;

internal sealed class MoYuWidgetContentProvider(MoYuCoordinator? pond) : IWidgetContentProvider
{
    public WidgetKind WidgetKind => WidgetKind.MoYu;
    public bool CanCreateDetachedContent => true;
    public IWidgetContent CreateDetachedContent(WidgetConfig config, WidgetContentProviderContext context) =>
        new MoYuWidgetContentAdapter(config, pond ?? throw new InvalidOperationException("The MoYu coordinator was not configured."));
}
