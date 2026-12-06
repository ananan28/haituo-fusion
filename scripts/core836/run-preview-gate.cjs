'use strict';
const path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process');
const dir=path.resolve('.build/core836-final'),out=path.join(dir,'audit'),runtime=require(path.resolve('.build/probe/node_modules/electron'));
const asar=path.join(dir,'payload',process.platform==='darwin'?'海拓.app/Contents/Resources/app.asar':'resources/app.asar');
fs.mkdirSync(out,{recursive:true});
for(const [name,proof] of [['verify-group-stability.cjs','group-stability.json'],['verify-preview-edge.cjs','preview.json'],['verify-visible-overlay.cjs','paint.json']]){
 const file=path.join(out,proof);fs.rmSync(file,{force:true});
 const r=cp.spawnSync(runtime,[path.join(__dirname,name),asar,out],{stdio:'inherit',timeout:90000});
 if(r.error)throw r.error;if(r.status!==0||!fs.existsSync(file))throw Error('Native gate failed: '+name);
 console.log(name,fs.readFileSync(file,'utf8'));
}
