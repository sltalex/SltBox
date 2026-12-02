using System.Security.Cryptography;

namespace DeskBox.Core.Persistence;

internal static class DesktopMappingFileStore
{
    internal static void Write(string path, string json)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temp = path + ".tmp";
        using (var file = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            using var writer = new StreamWriter(file, leaveOpen: true);
            writer.Write(json);
            writer.Flush();
            file.Flush(flushToDisk: true);
        }
        File.Move(temp, path, overwrite: true);
    }

    internal static string GetNativeCopy(string library)
    {
        string source = Path.Combine(AppContext.BaseDirectory, library);
        byte[] bytes = File.ReadAllBytes(source);
        byte[] hash = SHA256.HashData(bytes);
        string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "DeskBox", "native-cache", Convert.ToHexString(hash));
        Directory.CreateDirectory(folder);
        string target = Path.Combine(folder, library);
        if (!File.Exists(target))
        {
            string temp = target + "." + Guid.NewGuid().ToString("N");
            File.WriteAllBytes(temp, bytes);
            try { File.Move(temp, target, overwrite: false); }
            catch (IOException) when (File.Exists(target)) { File.Delete(temp); }
        }
        if (!SHA256.HashData(File.ReadAllBytes(target)).SequenceEqual(hash))
            throw new IOException("Desktop mapping native cache hash mismatch.");
        return target;
    }
}
