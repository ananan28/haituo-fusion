'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {baseline,snapshot}=require('./upgrade-log-witness.cjs');
test('only current launch, including new and rotated logs; no raw content',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ht-log-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const paths=['one','two','three'].map(x=>path.join(root,x));
 fs.writeFileSync(paths[0],'SQLITE_NOTADB\n');fs.writeFileSync(paths[2],'Unhandled Error\n');
 const state=baseline(paths);assert.deepEqual(snapshot(state),{changedLogs:0,markers:[]});
 fs.appendFileSync(paths[0],'getSQLKey: decrypting key secret-sentinel\n');
 fs.writeFileSync(paths[1],'onDatabaseInitializationError: secret-sentinel\n');
 fs.renameSync(paths[2],paths[2]+'.old');fs.writeFileSync(paths[2],'Error while decrypting the ciphertext secret-sentinel\n');
 assert.deepEqual(snapshot(state),{changedLogs:3,markers:['dbInitFailed','decryptStarted','decryptUnavailable']});
});
