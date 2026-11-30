// Native offline probe. Only generated keys; session state crosses the storage
// boundary as serialized bytes, never as a live native handle.
const assert=require('node:assert/strict'),path=require('node:path');
const {createRequire}=require('node:module');
const pkg='@signalapp/libsignal-client';
const from=root=>createRequire(path.resolve(root,'package.json'));
const load=from(process.argv[2]),S=load(pkg);
const candidate=load(pkg+'/package.json').version;
assert.equal(candidate,'0.101.2');
const prev=process.argv[3]?from(process.argv[3])(pkg):S;
const makeAddress=(L,i)=>L.ProtocolAddress.new(i===1?'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',1);
function client(L,i,serialized){
 const data=serialized??{key:L.PrivateKey.generate().serialize(),sessions:new Map(),trusted:new Map()};
 const key=L.PrivateKey.deserialize(data.key),address=makeAddress(L,i);
 const sessions=new class extends L.SessionStore{
  async saveSession(a,r){data.sessions.set(a.toString(),r.serialize())}
  async getSession(a){const r=data.sessions.get(a.toString());return r?L.SessionRecord.deserialize(r):null}
  async getExistingSessions(as){return (await Promise.all(as.map(a=>this.getSession(a)))).filter(Boolean)}
 };
 const identity=new class extends L.IdentityKeyStore{
  async getIdentityKey(){return key} async getLocalRegistrationId(){return i}
  async getIdentity(a){const k=data.trusted.get(a.toString());return k?L.PublicKey.deserialize(k):null}
  async isTrustedIdentity(a,k){const known=await this.getIdentity(a);return !known||known.equals(k)}
  async saveIdentity(a,k){assert(await this.isTrustedIdentity(a,k));data.trusted.set(a.toString(),k.serialize());return L.IdentityChange.NewOrUnchanged}
 };
 return {address,key,sessions,identity,data};
}
async function run(){
 const A=client(prev,1),B=client(prev,2),ec=prev.PrivateKey.generate(),sp=prev.PrivateKey.generate(),kem=prev.KEMKeyPair.generate();
 const sign=k=>B.key.sign(k.getPublicKey().serialize()),time=Date.now();
 const bundle=prev.PreKeyBundle.new(2,1,1,ec.getPublicKey(),2,sp.getPublicKey(),sign(sp),B.key.getPublicKey(),3,kem.getPublicKey(),sign(kem));
 await prev.processPreKeyBundle(bundle,B.address,A.address,A.sessions,A.identity);
 const message=Buffer.from('first contact'),ct=await prev.signalEncrypt(message,B.address,A.address,A.sessions,A.identity);
 const plain=await prev.signalDecryptPreKey(prev.PreKeySignalMessage.deserialize(ct.serialize()),A.address,B.address,B.sessions,B.identity,
  {getPreKey:async id=>prev.PreKeyRecord.new(id,ec.getPublicKey(),ec),removePreKey:async()=>{}},
  {getSignedPreKey:async id=>prev.SignedPreKeyRecord.new(id,time,sp.getPublicKey(),sp,sign(sp))},
  {getKyberPreKey:async id=>prev.KyberPreKeyRecord.new(id,time,kem,sign(kem)),markKyberPreKeyUsed:async()=>{}});
 assert.deepEqual(Buffer.from(plain),message);
 const a=client(S,1,A.data),b=client(S,2,B.data),reply=Buffer.from('reply after reopening the session');
 const c=await S.signalEncrypt(reply,a.address,b.address,b.sessions,b.identity);
 assert.deepEqual(Buffer.from(await S.signalDecrypt(S.SignalMessage.deserialize(c.serialize()),b.address,a.address,a.sessions,a.identity)),reply);
 console.log('PASS: native first contact, first-message decryption, reopen serialized sessions, encrypted reply; libsignal '+candidate);
}
run().catch(e=>{console.error(e);process.exitCode=1});
