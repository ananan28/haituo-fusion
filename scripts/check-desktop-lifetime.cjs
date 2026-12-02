'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const app=path.resolve(process.argv[2] || 'src/app');
const upstream=require('./signal-upstream.json'),cfg=require('../project.json');
// Read the packaged header explicitly, including when ELECTRON_RUN_AS_NODE uses ordinary Node fs.
const packed=app.endsWith('.asar');
const raw=packed ? (function(){let io=fs;try{io=require('original-fs')}catch{}return io.readFileSync(app)})() : null;
const header=raw&&JSON.parse(raw.subarray(16,16+raw.readUInt32LE(12)).toString('utf8'));
function read(rel){
 if(!packed)return fs.readFileSync(path.join(app,rel));
 let n=header; for(const segment of rel.split('/')) n=n.files[segment];
 if(n.unpacked) return fs.readFileSync(path.join(app+'.unpacked',rel));
 const offset=8+raw.readUInt32LE(4)+Number(n.offset); return raw.subarray(offset,offset+n.size);
}
const pkg=JSON.parse(read('package.json')),rel='config/local-production.json',bytes=read(rel);
const [size,digest]=upstream.entries[rel],hash=crypto.createHash('sha256').update(bytes).digest('hex');
const {buildExpiration:expires}=JSON.parse(bytes);
if(packed && pkg.haituoVersion!==cfg.versions[process.platform==='darwin'?'macos':'windows'])throw Error('Incorrect packaged Haituo version');
if (pkg.version!==upstream.signalVersion || cfg.signalProtocolVersion!==pkg.version || size!==bytes.length || digest!==hash || !Number.isSafeInteger(expires) || expires<=Date.now())
 throw Error('Expired, wrong or unverified upstream Signal Desktop build');
for(const core of ['bundles/main.js','bundles/preload/main.js']){
 const [length,want]=upstream.entries[core], b=read(core);
 if(b.length!==length || crypto.createHash('sha256').update(b).digest('hex')!==want)
  throw Error('Upstream desktop core mismatch: '+core);
}
console.log('Signal Desktop',pkg.version,'upstream expiry',new Date(expires).toISOString());
