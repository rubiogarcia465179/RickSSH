using System.Buffers.Binary;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text;
using RickSSH.App.Win32;
using RickSSH.Host;

namespace RickSSH.App.Services;

/// <summary>
/// The Windows clipboard, through Win32 on the UI thread. Another app can hold the clipboard open
/// for a moment, so opening it retries briefly instead of failing the paste.
/// </summary>
internal static class ClipboardService
{
    /// <summary>What is on the clipboard. A screenshot comes as its raw bitmap, for <see cref="SaveScreenshot"/>.</summary>
    public static (ClipboardContent Content, byte[]? Screenshot) Read()
    {
        using var _ = Open();
        if (Native.IsClipboardFormatAvailable(Native.CF_HDROP))
        {
            var drop = Native.GetClipboardData(Native.CF_HDROP);
            var files = new List<string>();
            var count = Native.DragQueryFile(drop, 0xFFFFFFFF, null, 0);
            for (uint i = 0; i < count; i++)
            {
                var buf = new char[Native.DragQueryFile(drop, i, null, 0) + 1];
                var n = Native.DragQueryFile(drop, i, buf, (uint)buf.Length);
                files.Add(new string(buf, 0, (int)n));
            }

            return (new ClipboardContent("files", null, files), null);
        }

        if (Native.IsClipboardFormatAvailable(Native.CF_UNICODETEXT) && Locked(Native.GetClipboardData(Native.CF_UNICODETEXT), (p, size) => Marshal.PtrToStringUni(p, (int)(size / 2)).Split('\0')[0]) is { } text)
        {
            return (new ClipboardContent("text", text, []), null);
        }

        if (Native.IsClipboardFormatAvailable(Native.CF_DIB) && Locked(Native.GetClipboardData(Native.CF_DIB), CopyBytes) is { } dib)
        {
            return (new ClipboardContent("empty", null, []), dib);
        }

        return (new ClipboardContent("empty", null, []), null);
    }

    /// <summary>A screenshot on the clipboard becomes a PNG file on the server. Runs on any thread.</summary>
    public static ClipboardContent SaveScreenshot(byte[] dib, string tempDir)
    {
        if (DibToPng(dib) is not { } png)
        {
            return new ClipboardContent("empty", null, []);
        }

        Directory.CreateDirectory(tempDir);
        var path = Path.Combine(tempDir, $"clipboard-{DateTime.Now:yyyyMMdd-HHmmss}.png");
        File.WriteAllBytes(path, png);
        return new ClipboardContent("files", null, [path]);
    }

    public static void WriteText(string text)
    {
        var bytes = Encoding.Unicode.GetBytes(text + "\0");
        using var _ = Open();
        Native.EmptyClipboard();
        Set(Native.CF_UNICODETEXT, bytes);
    }

    public static void WriteFiles(IEnumerable<string> paths)
    {
        // DROPFILES header (20 bytes, wide names) + "a\0b\0\0".
        var names = Encoding.Unicode.GetBytes(string.Concat(paths.Select(p => p + "\0")) + "\0");
        var data = new byte[20 + names.Length];
        BinaryPrimitives.WriteInt32LittleEndian(data, 20);
        BinaryPrimitives.WriteInt32LittleEndian(data.AsSpan(16), 1); // fWide
        names.CopyTo(data, 20);
        using var _ = Open();
        Native.EmptyClipboard();
        Set(Native.CF_HDROP, data);
    }

    private static void Set(uint format, byte[] data)
    {
        var mem = Native.GlobalAlloc(Native.GMEM_MOVEABLE, (nuint)data.Length);
        Marshal.Copy(data, 0, Native.GlobalLock(mem), data.Length);
        Native.GlobalUnlock(mem);
        if (Native.SetClipboardData(format, mem) == IntPtr.Zero)
        {
            Native.GlobalFree(mem); // ownership passes to the clipboard only on success
        }
    }

    private static T? Locked<T>(IntPtr mem, Func<IntPtr, nuint, T?> read)
    {
        var p = mem == IntPtr.Zero ? IntPtr.Zero : Native.GlobalLock(mem);
        if (p == IntPtr.Zero)
        {
            return default;
        }

        try
        {
            return read(p, Native.GlobalSize(mem));
        }
        finally
        {
            Native.GlobalUnlock(mem);
        }
    }

    private static Closer Open()
    {
        for (var attempt = 0; ; attempt++)
        {
            if (Native.OpenClipboard(AppWindow.Handle))
            {
                return default;
            }

            if (attempt >= 10)
            {
                throw new IOException("The clipboard is in use by another app.");
            }

            Thread.Sleep(15);
        }
    }

    private readonly struct Closer : IDisposable
    {
        public void Dispose() => Native.CloseClipboard();
    }

    private static byte[] CopyBytes(IntPtr p, nuint size)
    {
        var bytes = new byte[(int)size];
        Marshal.Copy(p, bytes, 0, bytes.Length);
        return bytes;
    }

    /// <summary>A 24- or 32-bit clipboard bitmap (what screenshots are) as a PNG file.</summary>
    internal static byte[]? DibToPng(byte[] dib)
    {
        if (dib.Length < 40)
        {
            return null;
        }

        var headerSize = BinaryPrimitives.ReadInt32LittleEndian(dib);
        var width = BinaryPrimitives.ReadInt32LittleEndian(dib.AsSpan(4));
        var rawHeight = BinaryPrimitives.ReadInt32LittleEndian(dib.AsSpan(8));
        var bpp = BinaryPrimitives.ReadUInt16LittleEndian(dib.AsSpan(14));
        var compression = BinaryPrimitives.ReadInt32LittleEndian(dib.AsSpan(16));
        var height = Math.Abs(rawHeight);
        if (width <= 0 || height == 0 || bpp is not (24 or 32) || compression is not (0 or 3))
        {
            return null;
        }

        // BI_BITFIELDS with a 40-byte header puts three colour masks after it.
        var offset = headerSize + (compression == 3 && headerSize == 40 ? 12 : 0);
        var stride = (width * bpp / 8 + 3) & ~3;
        if ((long)offset + (long)stride * height > dib.Length)
        {
            return null;
        }

        // Alpha is often garbage (0) in 32-bit screenshots; use it only if some pixel has it set.
        var useAlpha = false;
        if (bpp == 32)
        {
            for (var i = offset + 3; i < offset + stride * height && !useAlpha; i += 4)
            {
                useAlpha = dib[i] != 0;
            }
        }

        var bytesPerPixel = useAlpha ? 4 : 3;
        var raw = new byte[(width * bytesPerPixel + 1) * height];
        for (var y = 0; y < height; y++)
        {
            var src = offset + stride * (rawHeight > 0 ? height - 1 - y : y); // bottom-up unless height < 0
            var dst = y * (width * bytesPerPixel + 1) + 1; // filter byte 0 = none
            for (var x = 0; x < width; x++, src += bpp / 8, dst += bytesPerPixel)
            {
                raw[dst] = dib[src + 2];
                raw[dst + 1] = dib[src + 1];
                raw[dst + 2] = dib[src];
                if (useAlpha)
                {
                    raw[dst + 3] = dib[src + 3];
                }
            }
        }

        using var ms = new MemoryStream();
        ms.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        var ihdr = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(ihdr, width);
        BinaryPrimitives.WriteInt32BigEndian(ihdr.AsSpan(4), height);
        ihdr[8] = 8;
        ihdr[9] = (byte)(useAlpha ? 6 : 2);
        Chunk(ms, "IHDR", ihdr);
        using (var z = new MemoryStream())
        {
            using (var zs = new ZLibStream(z, CompressionLevel.Fastest, leaveOpen: true))
            {
                zs.Write(raw);
            }

            Chunk(ms, "IDAT", z.ToArray());
        }

        Chunk(ms, "IEND", []);
        return ms.ToArray();
    }

    private static void Chunk(Stream s, string type, byte[] data)
    {
        Span<byte> n = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(n, data.Length);
        s.Write(n);
        var typed = new byte[4 + data.Length];
        Encoding.ASCII.GetBytes(type).CopyTo(typed, 0);
        data.CopyTo(typed, 4);
        s.Write(typed);
        BinaryPrimitives.WriteUInt32BigEndian(n, Crc32(typed));
        s.Write(n);
    }

    private static readonly uint[] CrcTable = Enumerable.Range(0, 256).Select(n =>
    {
        var c = (uint)n;
        for (var k = 0; k < 8; k++)
        {
            c = (c & 1) != 0 ? 0xEDB88320 ^ (c >> 1) : c >> 1;
        }

        return c;
    }).ToArray();

    private static uint Crc32(byte[] data)
    {
        var c = 0xFFFFFFFFu;
        foreach (var b in data)
        {
            c = CrcTable[(c ^ b) & 0xFF] ^ (c >> 8);
        }

        return c ^ 0xFFFFFFFFu;
    }
}
