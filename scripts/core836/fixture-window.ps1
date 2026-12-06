# Identify the particular shipped renderer selected by this CI session. Electron
# can own multiple top-level windows; Process.MainWindowHandle is not an identity.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
public static class GateWindow {
 delegate bool Visitor(IntPtr h,IntPtr arg);
 [DllImport("user32.dll")] static extern bool EnumWindows(Visitor cb,IntPtr p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
 [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h,int mode);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 public static IntPtr Find(int id){
  var a=new List<IntPtr>();int owned=0;EnumWindows(delegate(IntPtr h,IntPtr p){int pid;GetWindowThreadProcessId(h,out pid);if(pid!=id||!IsWindowVisible(h))return true;
   owned++;var t=new StringBuilder(512);GetWindowText(h,t,t.Capacity);if(t.ToString()=="HaituoGate-"+id)a.Add(h);return true;},IntPtr.Zero);
  if(a.Count!=1)throw new Exception("Fixture HWND not unique; visible process windows="+owned+" marked="+a.Count);
  var target=a[0];if(IsIconic(target))ShowWindowAsync(target,9);BringWindowToTop(target);SetForegroundWindow(target);return target;
 }
}
'@
