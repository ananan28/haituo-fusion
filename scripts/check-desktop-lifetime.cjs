'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const app=path.resolve(process.argv[2] || 'src/app');
const upstream=require('./signal-upstream.json'),cfg=require('../project.json');
const read=rel=>fs.readFileSync(path.join(app,rel));
const pkg=JSON.parse(read('package.json')),rel='config/local-production.json',bytes=read(rel);
const [size,digest]=upstream.entries[rel],hash=crypto.createHash('sha256').update(bytes).digest('hex');
const {buildExpiration:expires}=JSON.parse(bytes);
if (pkg.version!==upstream.signalVersion || cfg.signalProtocolVersion!==pkg.version || size!==bytes.length || digest!==hash || !Number.isSafeInteger(expires) || expires<=Date.now())
 throw Error('Expired, wrong or unverified upstream Signal Desktop build');
console.log('Signal Desktop',pkg.version,'upstream expiry',new Date(expires).toISOString());
