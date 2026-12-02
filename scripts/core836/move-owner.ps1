param([int]$AppId)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public class HtMove {
 [StructLayout(LayoutKind.Sequential)]public struct R{public int l,t,r,b;}
 [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr h,out R r);
 [DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int w,int z,uint flags);
 [DllImport("user32.dll")]static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
 [DllImport("user32.dll")]static extern uint GetDpiForWindow(IntPtr hwnd);
 public static string Check(IntPtr h){SetThreadDpiAwarenessContext(new IntPtr(-4));R b,a;if(h==IntPtr.Zero||!GetWindowRect(h,out b)||!SetWindowPos(h,IntPtr.Zero,b.l+23,b.t+17,0,0,0x15)||!GetWindowRect(h,out a))throw new Exception("Window move failed");double s=GetDpiForWindow(h)/96.0;return String.Format(System.Globalization.CultureInfo.InvariantCulture,"{0},{1}",(a.l-b.l)/s,(a.t-b.t)/s);}
}
'@
[Console]::Out.Write([HtMove]::Check((Get-Process -Id $AppId).MainWindowHandle))
