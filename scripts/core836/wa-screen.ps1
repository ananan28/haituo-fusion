# CI-only: sample the actual visible Windows desktop at this application's client coordinates.
# Print luminance grid to the private parent pipe only. Never write pixels to disk.
param([int]$AppId,[double]$CssX,[double]$CssY,[double]$CssW,[double]$CssH,[double]$ViewportW,[double]$ViewportH)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public class HtPixelProbe {
 [StructLayout(LayoutKind.Sequential)] public struct RECT {public int l,t,r,b;}
 [StructLayout(LayoutKind.Sequential)] public struct POINT {public int x,y;}
 [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr v);
 [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref POINT p);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,uint flag);
 public static string Read(IntPtr hwnd,double cx,double cy,double cw,double ch,double vw,double vh){
  SetThreadDpiAwarenessContext(new IntPtr(-4));
  RECT r;var p=new POINT();if(hwnd==IntPtr.Zero)return "ERR:NO_HWND";if(!IsWindowVisible(hwnd))return "ERR:HIDDEN";if(IsIconic(hwnd))return "ERR:MINIMIZED";if(!GetClientRect(hwnd,out r)||!ClientToScreen(hwnd,ref p))return "ERR:NO_CLIENT_BOUNDS";
  // Determine viewport origin/scale independently from two test-only markers on
  // the shell toolbar. No marker is placed over the WhatsApp verification region.
  int clientW=r.r-r.l,headerH=Math.Min(180,r.b-r.t);if(clientW<260||headerH<20)return "ERR:NO_CLIENT_BOUNDS";
  double ax=0,ay=0,bx=0,by=0;int na=0,nb=0;
  using(var top=new Bitmap(clientW,headerH)){using(var g=Graphics.FromImage(top)){g.CopyFromScreen(p.x,p.y,0,0,top.Size,CopyPixelOperation.SourceCopy);}
   for(int yy=0;yy<headerH;yy++)for(int xx=0;xx<clientW;xx++){var c=top.GetPixel(xx,yy);
    if(Math.Abs(c.R-251)<=2&&Math.Abs(c.G-17)<=2&&Math.Abs(c.B-211)<=2){ax+=xx+.5;ay+=yy+.5;na++;}
    if(Math.Abs(c.R-13)<=2&&Math.Abs(c.G-243)<=2&&Math.Abs(c.B-179)<=2){bx+=xx+.5;by+=yy+.5;nb++;}}}
  if(na<6||nb<6||Math.Abs(ay/na-by/nb)>2)return "ERR:NO_CALIBRATION";
  double scale=(bx/nb-ax/na)/200.0;
  int x=p.x+(int)Math.Round(ax/na+(cx-18)*scale),y=p.y+(int)Math.Round(ay/na+(cy-10)*scale),w=(int)Math.Round(cw*scale),h=(int)Math.Round(ch*scale);
  if(w<32||h<32||w*h>4000000||scale<0.4||scale>5)return "ERR:BAD_SCALE";
  var center=new POINT{x=x+w/2,y=y+h/2};bool seen=GetAncestor(WindowFromPoint(center),2)==hwnd;
  long[] sum=new long[1024];int[] count=new int[1024];byte[] means=new byte[1024];
  using(var img=new Bitmap(w,h)){using(var g=Graphics.FromImage(img)){g.CopyFromScreen(x,y,0,0,img.Size,CopyPixelOperation.SourceCopy);}
   for(int yy=0;yy<h;yy++)for(int xx=0;xx<w;xx++){var c=img.GetPixel(xx,yy);int i=(yy*32/h)*32+xx*32/w;sum[i]+=54*c.R+183*c.G+19*c.B;count[i]++;}}
  for(int i=0;i<1024;i++)means[i]=(byte)(sum[i]/(count[i]*256L));
  return (seen?"1":"0")+" "+Convert.ToBase64String(means);
 }
}
'@
. (Join-Path $PSScriptRoot 'fixture-window.ps1')
$handle=[GateWindow]::Find($AppId)
[Console]::Out.Write([HtPixelProbe]::Read($handle,$CssX,$CssY,$CssW,$CssH,$ViewportW,$ViewportH))
