using System.Text.Json.Nodes;

namespace DeskBox.Core.Persistence;

internal static class SevenPawsFileStore
{
    internal static void PrepareDesktopSettings(string root)
    {
        Directory.CreateDirectory(root);
        string path = Path.Combine(root, "settings.json");
        string migration = Path.Combine(root, "always-on-top-default-off-v1.json");
        bool exists = File.Exists(path);
        if (exists && File.Exists(migration)) return;
        JsonObject settings = exists ? JsonNode.Parse(File.ReadAllText(path))!.AsObject() : new()
        {
            ["showTrayIcon"] = false, ["autostart"] = false, ["privacyMode"] = false,
            ["showKeyLabels"] = true, ["mcpEnabled"] = false, ["scale"] = 0.6
        };
        settings["alwaysOnTop"] = false;
        AtomicWrite(path, settings.ToJsonString());
        AtomicWrite(migration, "{\"version\":1}");
    }

    internal static void CopyLegacy(string source, string target) => File.Copy(source, target);
    internal static void DeleteCommand(string path) => File.Delete(path);
    internal static void DeleteInputActivity(string root) => File.Delete(Path.Combine(root, "input-activity.json"));
    internal static void AtomicWrite(string path, string json)
    {
        string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temp, json);
            File.Move(temp, path, overwrite: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            try { File.Delete(temp); }
            catch (Exception cleanupError) when (cleanupError is IOException or UnauthorizedAccessException) { }
            throw;
        }
    }
}
