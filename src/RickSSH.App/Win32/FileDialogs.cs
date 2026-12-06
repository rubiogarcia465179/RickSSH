using System.Runtime.InteropServices;
using RickSSH.Host;

namespace RickSSH.App.Win32;

/// <summary>Windows' own Open / Save / Select folder dialogs (the Explorer-style ones), through COM.</summary>
internal static class FileDialogs
{
    private const uint FOS_OVERWRITEPROMPT = 0x2, FOS_PICKFOLDERS = 0x20, FOS_FORCEFILESYSTEM = 0x40,
        FOS_ALLOWMULTISELECT = 0x200, FOS_PATHMUSTEXIST = 0x800, FOS_FILEMUSTEXIST = 0x1000;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private const int ERROR_CANCELLED = unchecked((int)0x800704C7);

    public static string[] Open(IntPtr owner, string title, bool multiSelect, bool folders, FileFilter? filter)
    {
        var d = (IFileOpenDialog)new FileOpenDialogClass();
        try
        {
            d.GetOptions(out var fos);
            fos |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | (folders ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST) | (multiSelect ? FOS_ALLOWMULTISELECT : 0);
            d.SetOptions(fos);
            d.SetTitle(title);
            if (!folders)
            {
                var specs = Specs(filter);
                d.SetFileTypes((uint)specs.Length, specs);
            }

            if (!Show(d.Show(owner)))
            {
                return [];
            }

            d.GetResults(out var items);
            items.GetCount(out var count);
            var paths = new string[count];
            for (uint i = 0; i < count; i++)
            {
                items.GetItemAt(i, out var item);
                paths[i] = PathOf(item);
            }

            return paths;
        }
        finally
        {
            Marshal.ReleaseComObject(d);
        }
    }

    public static string? Save(IntPtr owner, string title, string defaultName, FileFilter? filter)
    {
        var d = (IFileSaveDialog)new FileSaveDialogClass();
        try
        {
            d.GetOptions(out var fos);
            d.SetOptions(fos | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_OVERWRITEPROMPT);
            d.SetTitle(title);
            var specs = Specs(filter);
            d.SetFileTypes((uint)specs.Length, specs);
            if (filter?.Extensions.FirstOrDefault() is { } ext)
            {
                d.SetDefaultExtension(ext);
            }

            d.SetFileName(defaultName);
            if (!Show(d.Show(owner)))
            {
                return null;
            }

            d.GetResult(out var item);
            return PathOf(item);
        }
        finally
        {
            Marshal.ReleaseComObject(d);
        }
    }

    private static bool Show(int hr) => hr == ERROR_CANCELLED ? false : hr >= 0 ? true : throw Marshal.GetExceptionForHR(hr)!;

    private static FilterSpec[] Specs(FileFilter? f) => f is null
        ? [new("All files", "*.*")]
        : [new(f.Name, string.Join(';', f.Extensions.Select(e => "*." + e))), new("All files", "*.*")];

    private static string PathOf(IShellItem item)
    {
        item.GetDisplayName(SIGDN_FILESYSPATH, out var p);
        try
        {
            return Marshal.PtrToStringUni(p) ?? "";
        }
        finally
        {
            Marshal.FreeCoTaskMem(p);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private readonly struct FilterSpec(string name, string spec)
    {
        [MarshalAs(UnmanagedType.LPWStr)] private readonly string _name = name;
        [MarshalAs(UnmanagedType.LPWStr)] private readonly string _spec = spec;
    }

    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialogClass;

    [ComImport, Guid("C0B4E2F3-BA21-4773-8DBA-335EC946EB8B")]
    private class FileSaveDialogClass;

    // IFileDialog's methods, in vtable order, repeated in each interface (COM interop needs that).
    [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, [MarshalAs(UnmanagedType.LPArray)] FilterSpec[] specs);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint fos);
        void GetOptions(out uint fos);
        void SetDefaultFolder(IShellItem item);
        void SetFolder(IShellItem item);
        void GetFolder(out IShellItem item);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetResult(out IShellItem item);
        void AddPlace(IShellItem item, int place);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string ext);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr filter);
        void GetResults(out IShellItemArray items);
        void GetSelectedItems(out IShellItemArray items);
    }

    [ComImport, Guid("84bccd23-5fde-4cdb-aea4-af64b83d78ab"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileSaveDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, [MarshalAs(UnmanagedType.LPArray)] FilterSpec[] specs);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint fos);
        void GetOptions(out uint fos);
        void SetDefaultFolder(IShellItem item);
        void SetFolder(IShellItem item);
        void GetFolder(out IShellItem item);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetResult(out IShellItem item);
        void AddPlace(IShellItem item, int place);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string ext);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr bc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint sigdn, out IntPtr name);
        void GetAttributes(uint mask, out uint attributes);
        void Compare(IShellItem other, uint hint, out int order);
    }

    [ComImport, Guid("b63ea76d-1f85-456f-a19c-48159efa858b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItemArray
    {
        void BindToHandler(IntPtr bc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetPropertyStore(int flags, ref Guid riid, out IntPtr ppv);
        void GetPropertyDescriptionList(IntPtr keyType, ref Guid riid, out IntPtr ppv);
        void GetAttributes(int flags, uint mask, out uint attributes);
        void GetCount(out uint count);
        void GetItemAt(uint index, out IShellItem item);
        void EnumItems(out IntPtr e);
    }
}
