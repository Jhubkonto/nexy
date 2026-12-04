// Toolhelp snapshots work without WMI, which can be unavailable to a restricted
// Windows account. Keep the root alive until its descendants have been stopped.
export function windowsDescendantCleanup(rootPid: number): string {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) throw new Error('Invalid process ID')
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class NexyProcessTree {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct Entry {
    public uint size, usage, pid;
    public UIntPtr heap;
    public uint module, threads, parent;
    public int priority;
    public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static List<uint> Descendants(uint root) {
    var snapshot = CreateToolhelp32Snapshot(2, 0);
    if (snapshot == new IntPtr(-1)) throw new System.ComponentModel.Win32Exception();
    var entries = new List<Entry>();
    try {
      var entry = new Entry(); entry.size = (uint)Marshal.SizeOf(typeof(Entry));
      if (!Process32FirstW(snapshot, ref entry)) throw new System.ComponentModel.Win32Exception();
      do { entries.Add(entry); } while (Process32NextW(snapshot, ref entry));
    } finally { CloseHandle(snapshot); }
    var found = new List<uint>(); var pending = new Queue<uint>();
    var seen = new HashSet<uint>(); seen.Add(root); pending.Enqueue(root);
    while (pending.Count > 0) {
      uint parent = pending.Dequeue();
      foreach (var entry in entries) {
        if (entry.parent == parent && seen.Add(entry.pid)) {
          found.Add(entry.pid); pending.Enqueue(entry.pid);
        }
      }
    }
    found.Reverse(); return found;
  }
}
'@
foreach ($descendant in [NexyProcessTree]::Descendants(${rootPid})) {
  Stop-Process -Id $descendant -Force -ErrorAction SilentlyContinue
}
`
}
