param([int]$AppId,[string]$Action)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'fixture-window.ps1')
$handle=[GateWindow]::Find($AppId)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class GateMove {
 [StructLayout(LayoutKind.Sequential)] public struct R { public int x,y,r,b; }
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out R r);
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int ht,uint flags);
 [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v);
 [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
 [StructLayout(LayoutKind.Sequential)] public struct P { public int x,y; }
 [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out R r);
 [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref P p);
 [DllImport("user32.dll")] static extern bool GetCursorPos(out P p);
 public static string Point(IntPtr h){
  SetThreadDpiAwarenessContext(new IntPtr(-4));R r;P p=new P{x=320,y=260};
  // Sample the same client location, independent of decorations or resizing.
  if(h==IntPtr.Zero || !GetClientRect(h,out r)||r.r<=p.x||r.b<=p.y||!ClientToScreen(h,ref p))throw new Exception("Invalid fixture client bounds");
  if(!SetCursorPos(p.x-5,p.y))throw new Exception("Cannot prime fixture pointer");
  System.Threading.Thread.Sleep(40);P actual;if(!SetCursorPos(p.x,p.y)||!GetCursorPos(out actual)||actual.x!=p.x||actual.y!=p.y)throw new Exception("OS did not place pointer at target");
  return actual.x+","+actual.y;
 }
 public static bool Move(IntPtr h){SetThreadDpiAwarenessContext(new IntPtr(-4));R r;return h!=IntPtr.Zero && GetWindowRect(h,out r) && SetWindowPos(h,IntPtr.Zero,r.x+23,r.y+17,0,0,0x0015);}
}
'@
if($Action -eq 'point'){[GateMove]::Point($handle);exit 0}
if(-not [GateMove]::Move($handle)){throw 'Cannot move fixture window'}
