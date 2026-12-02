'use strict';
// Only 32x32 aggregate luminance is compared internally. Do not print screenshots or sample grids.
const z=require('node:zlib'),N=32;
function grid(encoded,r,v){
 const buf=Buffer.from(encoded,'base64');if(!buf.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))throw Error('Unexpected capture format');
 let w,h,ch;const blocks=[];
 for(let i=8;i+12<=buf.length;){const len=buf.readUInt32BE(i),tag=buf.toString('ascii',i+4,i+8),b=buf.subarray(i+8,i+8+len);if(b.length!==len)throw Error('Incomplete capture');
 if(tag==='IHDR'){w=b.readUInt32BE(0);h=b.readUInt32BE(4);ch=({2:3,6:4})[b[9]];if(!ch||b[8]!==8||b[12]!==0||w*h>16000000)throw Error('Unsupported capture')}
 if(tag==='IDAT')blocks.push(b);i+=12+len}
 const stride=ch*w,data=z.inflateSync(Buffer.concat(blocks),{maxOutputLength:(stride+1)*h});
 const sx=Math.round(r.x*w/v.w),sy=Math.round(r.y*h/v.h),sw=Math.round(r.width*w/v.w),sh=Math.round(r.height*h/v.h);
 if(sx<0||sy<0||sw<N||sh<N||sx+sw>w+1||sy+sh>h+1)throw Error('Region outside viewport');
 const out=new Float64Array(N*N),num=new Uint32Array(N*N);let prev=Buffer.alloc(stride),row=Buffer.alloc(stride);
 for(let y=0;y<Math.min(sy+sh,h);y++){const start=y*(stride+1),f=data[start];if(f>4)throw Error('Unsupported PNG filter');
 for(let x=0;x<stride;x++){const left=x>=ch?row[x-ch]:0,up=prev[x],ul=x>=ch?prev[x-ch]:0,p=left+up-ul;let a=Math.abs(p-left),b=Math.abs(p-up),c=Math.abs(p-ul);
 row[x]=(data[start+1+x]+(f===4?(a<=b&&a<=c?left:b<=c?up:ul):f===3?(left+up)>>1:f===2?up:f===1?left:0))&255}
 if(y>=sy)for(let x=sx;x<Math.min(sx+sw,w);x++){const j=(Math.floor((y-sy)*N/sh)*N+Math.floor((x-sx)*N/sw)),k=x*ch;out[j]+=(54*row[k]+183*row[k+1]+19*row[k+2])/256;num[j]++}
 ;[prev,row]=[row,prev]}
 return Array.from(out,(a,i)=>num[i]?a/num[i]:0)
}
function compare(a,b){if(a.length!==N*N||b.length!==N*N)throw Error('Invalid paint witness');
 const n=a.length,mean=s=>s.reduce((x,y)=>x+y,0)/n,m1=mean(a),m2=mean(b);let xy=0,x2=0,y2=0;
 for(let i=0;i<n;i++){let x=a[i]-m1,y=b[i]-m2;xy+=x*y;x2+=x*x;y2+=y*y}
 return {variance:Math.round(y2/n),referenceVariance:Math.round(x2/n),correlation:Math.round(1000*xy/(Math.sqrt(x2*y2)||1))/1000};
}
module.exports={grid,compare};
