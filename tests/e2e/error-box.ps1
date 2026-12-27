# Prints the text of the message boxes the test build has open (never your own RickSSH's).
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Boxes {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w, Each e, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public static List<string> Of(int pid) {
    var r = new List<string>();
    EnumWindows((h, l) => { int q; GetWindowThreadProcessId(h, out q); var c = new StringBuilder(99); GetClassName(h, c, 99);
      if (q == pid && c.ToString() == "#32770") EnumChildWindows(h, (k, m) => { var s = new StringBuilder(2000); GetWindowText(k, s, 2000); if (s.Length > 0) r.Add(s.ToString()); return true; }, IntPtr.Zero);
      return true; }, IntPtr.Zero);
    return r;
  }
}
"@
Get-Process RickSSH -ErrorAction SilentlyContinue | Where-Object { $_.Path -like (Join-Path $env:TEMP 'rickssh-build\out-*') } | ForEach-Object { 'error box: ' + ([Boxes]::Of($_.Id) -join ' | ') }
