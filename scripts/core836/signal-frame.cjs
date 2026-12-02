'use strict';
// Compute luminance variance without writing any screen or QR bytes to disk.
module.exports=function pixels(image){
 const b=Buffer.from(image,'base64');if(!b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))throw Error('Invalid capture');
 let w,h,n;const blocks=[];
 for(let i=8;i+12<=b.length;){const size=b.readUInt32BE(i),type=b.toString('ascii',i+4,i+8),data=b.subarray(i+8,i+8+size);if(data.length!==size)throw Error('Truncated capture');
  if(type==='IHDR'){w=data.readUInt32BE(0);h=data.readUInt32BE(4);n=({2:3,6:4})[data[9]];if(!n||data[8]!==8||data[12]!==0||w<32||h<32||w*h>16777216)throw Error('Unsupported capture')}
  if(type==='IDAT')blocks.push(data);i+=size+12;
 }
 const stride=w*n,raw=require('node:zlib').inflateSync(Buffer.concat(blocks),{maxOutputLength:(stride+1)*h});if(raw.length!==(stride+1)*h)throw Error('Capture size mismatch');
 let s=0,ss=0,count=0;let prev=Buffer.alloc(stride),row=Buffer.alloc(stride);
 for(let y=0;y<h;y++){const start=y*(stride+1),f=raw[start];if(f>4)throw Error('Unknown PNG filter');
  for(let x=0;x<stride;x++){const l=x>=n?row[x-n]:0,u=prev[x],ul=x>=n?prev[x-n]:0,p=l+u-ul;
   const pl=Math.abs(p-l),pu=Math.abs(p-u),pul=Math.abs(p-ul);
   row[x]=(raw[start+x+1]+(f===4?(pl<=pu&&pl<=pul?l:pu<=pul?u:ul):f===3?(l+u)>>1:f===2?u:f===1?l:0))&255;
  }
  if(y%3===0)for(let x=0;x<w;x+=3){const a=(54*row[n*x]+183*row[n*x+1]+19*row[n*x+2])/256;s+=a;ss+=a*a;count++}
  [prev,row]=[row,prev];
 }
 return {bytes:b.length,variance:Math.round((ss/count-(s/count)**2)*100)/100};
};
