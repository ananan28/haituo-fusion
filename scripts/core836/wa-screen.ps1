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
  int W=r.r-r.l,H=r.b-r.t;if(W<128||H<128||W*H>8000000)return "ERR:INVALID_CLIENT";
  long ax=0,ay=0,bx=0,by=0;int an=0,bn=0;
  using(var top=new Bitmap(W,Math.Min(H,260))){
   using(var g=Graphics.FromImage(top)){g.CopyFromScreen(p.x,p.y,0,0,top.Size,CopyPixelOperation.SourceCopy);}
   for(int yy=0;yy<top.Height;yy++)for(int xx=0;xx<W;xx++){var c=top.GetPixel(xx,yy);
    if(xx<W/3 && Math.Abs(c.R-237)<5 && Math.Abs(c.G-21)<5 && Math.Abs(c.B-199)<5){ax+=xx;ay+=yy;an++;}
    if(xx>W*2/3 && Math.Abs(c.R-19)<5 && Math.Abs(c.G-233)<5 && Math.Abs(c.B-171)<5){bx+=xx;by+=yy;bn++;}
   }
  }
  if(an<30||bn<30||an>1800||bn>1800)return "ERR:NO_VISIBLE_HOST_MARKERS";
  double X=(double)ax/an+.5,Y=(double)ay/an+.5,scale=((double)bx/bn+.5-X)/(vw-40);
  if(Math.Abs((double)by/bn+.5-Y-54*scale)>2)return "ERR:HOST_AFFINE_MISMATCH";
  int x=(int)Math.Round(p.x+X+(cx-18)*scale),y=(int)Math.Round(p.y+Y+(cy-14)*scale),w=(int)Math.Round(cw*scale),h=(int)Math.Round(ch*scale);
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
$p = Get-Process -Id $AppId
$p.Refresh()
[Console]::Out.Write([HtPixelProbe]::Read($p.MainWindowHandle,$CssX,$CssY,$CssW,$CssH,$ViewportW,$ViewportH))
