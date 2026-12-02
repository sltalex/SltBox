#nullable enable
using System;
using System.Buffers.Binary;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace DeskBox.Core.Persistence;

internal sealed class MoYuPipe(Stream stream)
{
    private const int MaxMessageBytes = 3 * 1024 * 1024;
    private readonly SemaphoreSlim _writer = new(1);

    internal async Task SendAsync(string json, CancellationToken token)
    {
        byte[] data = Encoding.UTF8.GetBytes(json);
        if (data.Length is 0 or > MaxMessageBytes) throw new InvalidDataException("Invalid pond message size.");
        byte[] header = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(header, data.Length);
        await _writer.WaitAsync(token).ConfigureAwait(false);
        try
        {
            await stream.WriteAsync(header, token).ConfigureAwait(false);
            await stream.WriteAsync(data, token).ConfigureAwait(false);
        }
        finally { _writer.Release(); }
    }

    internal async Task<string> ReceiveAsync(CancellationToken token)
    {
        var header = new byte[4];
        await stream.ReadExactlyAsync(header, token).ConfigureAwait(false);
        int size = BinaryPrimitives.ReadInt32LittleEndian(header);
        if (size is < 1 or > MaxMessageBytes) throw new InvalidDataException("Invalid pond message size.");
        var data = new byte[size];
        await stream.ReadExactlyAsync(data, token).ConfigureAwait(false);
        return Encoding.UTF8.GetString(data);
    }
}
