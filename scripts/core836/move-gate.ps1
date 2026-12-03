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
 public static bool Point(IntPtr h){SetThreadDpiAwarenessContext(new IntPtr(-4));R r;return h!=IntPtr.Zero && GetWindowRect(h,out r) && SetCursorPos((r.x+r.r)/2,(r.y+r.b)/2);}
 public static bool Move(IntPtr h){SetThreadDpiAwarenessContext(new IntPtr(-4));R r;return h!=IntPtr.Zero && GetWindowRect(h,out r) && SetWindowPos(h,IntPtr.Zero,r.x+23,r.y+17,0,0,0x0015);}
}
'@
if($Action -eq 'point'){if(-not [GateMove]::Point($handle)){throw 'Cannot position fixture pointer'};exit 0}
if(-not [GateMove]::Move($handle)){throw 'Cannot move fixture window'}
