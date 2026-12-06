"""Carry over 1.6.9 voice callbacks, retaining the actual originating webContents."""
import subprocess
from port_shell import BASE, ROOT

def src(rel):
    return subprocess.check_output(['git','show',BASE+':src/app/bundles/'+rel],cwd=ROOT)

def once(blob,at,new):
    if blob.count(at)!=1:raise ValueError('Non-unique voice integration anchor '+repr(at[:90]))
    return blob.replace(at,new)

def extend(factory):
    old=src('main.js')
    safe=old[old.index(b'function haituoIsLoopbackHost('):old.index(b'function haituoBroadcastTranslationConfig(')]
    names=['activate-voice-control','capture-voice-media','transcribe-audio']
    output=b"""
{
 const f=require('node:crypto');
 const accountOf=e=>{
   if(e.senderFrame!==e.sender?.mainFrame)throw Error('Voice requires the selected application frame');
   const url=new URL(e.senderFrame.url);
   if(url.protocol==='file:'&&(e.sender===deps.getRoot?.()?.webContents||accounts.workspaceFor(e)))return accounts.workspaceFor(e)||$u;
   const account=workspaceForSession(e.sender.session);
   if(url.protocol==='https:'&&url.origin==='https://web.whatsapp.com'&&typeof account==='string'&&account)return account;
   if(url.protocol==='https:'&&url.origin==='https://web.telegram.org'&&typeof account==='string'&&account)return account;
   throw Error('Unregistered voice sender');
 };
"""+safe
    for index,name in enumerate(names):
        start=b'p.ipcMain.handle(`caisheng:'+name.encode()+b'`, '
        if old.count(start)!=1:raise ValueError('Unexpected voice route')
        begin=old.index(start)+len(start)
        end=b'), p.ipcMain.removeHandler(' if index<2 else b');\n}\n\na.n();'
        callback=old[begin:old.index(end,begin)]
        if not callback.startswith(b'async (e, t) => {') or not callback.endswith(b'}'):raise ValueError('Incomplete voice callback')
        callback=once(callback,b'Jp(e.senderFrame?.url ?? ``);',b'const voiceAccount=accountOf(e);Jp(e.senderFrame.url);')
        if name=='capture-voice-media':
            # Media responses may contain encrypted data or a partial range.
            # Only use a whole, recognizable audio file; otherwise let the player supply it.
            callback=once(callback,b'if (type === `Media` || mime.startsWith',b'if (params.response?.status !== 200) return; if (type === `Media` || mime.startsWith')
            callback=once(callback,b'if (bytes.length > 256 && bytes.length <= 104857600)',b"""if(bytes.length<=256||bytes.length>104857600)return; const magic=bytes.subarray(0,4).toString('latin1'), audioFile=['OggS','fLaC'].includes(magic)||(magic==='RIFF'&&bytes.toString('ascii',8,12)==='WAVE')||bytes.toString('ascii',4,8)==='ftyp'||bytes.readUInt32BE(0)===0x1a45dfa3||bytes.toString('ascii',0,3)==='ID3'||(bytes[0]===255&&(bytes[1]&224)===224);
                if (audioFile)""")
        if name=='transcribe-audio':
            callback=once(callback,b'AbortSignal.timeout(6e4)',b'AbortSignal.timeout(180000)')
            callback=once(callback,'；地址：${endpoint}；语音模型：${model}'.encode(),b'')
            callback=once(callback,b'i = `voice\\0',b'i = `voice169\\0${voiceAccount}\\0')
            # Preserve old caches; do not match another transcription profile's result.
            callback=once(callback,b'${(0,f.createHash)(`sha256`).update(preferredVoiceProvider===`openai`?openAIKey:r)',b'${(0,f.createHash)(`sha256`).update(preferredVoiceProvider===`keppl`?JSON.stringify([kepplEndpoint,n.kepplModel||"whisper-large-v3",kepplKey]):preferredVoiceProvider===`openai`?openAIKey:r)')
        output+=b'{const channel="caisheng:'+name.encode()+b'";const handle='+callback+b'; install(channel,handle);'
        output+=b'if(!accounts.backend)accounts.onVoiceSurface(channel,handle);'
        output+=b'}\n'
    return once(factory,b'const seed=(id,child)=>{',output+b'}\nconst seed=(id,child)=>{')

def render(ported):
    old=src('preload/main.js')
    fragment=old[old.index(b'    function HaituoInstallSignalVoiceTranscription()'):old.index(b'    function HaituoFormatMessageParagraphs(')]
    # The local reader chooses the target for a voice transcript as for text.
    lang="""
const haituoVoiceTarget = e => /[\\u3400-\\u9fff]/u.test(e) ? `en` : `zh-CN`;
async function recordCompleteVoice(audio) {
    const seconds = Number(audio.duration), source = audio.currentSrc || audio.src;
    const stream = audio.captureStream(), chunks = [], recorder = new MediaRecorder(stream);
    let ended = false;
    const done = new Promise((resolve, reject) => {
        recorder.ondataavailable = event => event.data.size && chunks.push(event.data);
        recorder.onerror = () => reject(Error(`语音录制失败`));
        recorder.onstop = () => ended && chunks.length ? resolve(new Blob(chunks, { type: recorder.mimeType || `audio/webm` })) : reject(Error(`语音未录完整，请等待语音下载完成后重试`));
    });
    const finish = () => {
        ended = Boolean(audio.ended) && (!Number.isFinite(seconds) || Math.abs(audio.currentTime - seconds) < 1.5) && (audio.currentSrc || audio.src) === source;
        recorder.state !== `inactive` && recorder.stop();
    };
    audio.addEventListener(`ended`, finish, { once: !0 });
    audio.addEventListener(`error`, finish, { once: !0 });
    try {
        audio.currentTime = 0;
        recorder.start(250);
        await audio.play();
        await Promise.race([ done, new Promise(resolve => setTimeout(resolve, Number.isFinite(seconds) ? Math.min(2147483000, seconds * 1000 + 30000) : Math.min(120000, Math.max(5000, 1000 * (seconds || 60) + 15000)))) ]);
        return await done;
    } finally {
        audio.removeEventListener(`ended`, finish), audio.removeEventListener(`error`, finish);
        recorder.state !== `inactive` && recorder.stop(), audio.pause();
        for (const track of stream.getTracks()) track.stop();
    }
}
""".encode()
    start=fragment.index(b'        const readAudio = async audio =>')
    stop=fragment.index(b'        const scan =',start)
    fragment=fragment[:start]+("""        const readAudio = async audio => {
            const source=audio.currentSrc||audio.src||audio.querySelector?.('source')?.src;
            if(source)try{
                const r=await fetch(source,{credentials:'include'});
                if(r.status===200 && !r.headers?.get('content-range')){
                    const blob=await r.blob();if(blob.size)return blob;
                }
            }catch{}
            if(typeof audio.captureStream==='function'&&typeof MediaRecorder==='function')return recordCompleteVoice(audio);
            throw Error('语音文件自动获取失败，请等待语音下载完成后重试');
        };
""").encode()+fragment[stop:]
    fragment=once(fragment,b'Ove(transcript.text)',b'haituoVoiceTarget(transcript.text)')
    # Do not start playback if the native mute lease cannot be acquired.
    fragment=once(fragment,b'await voiceMute({ muteOnly: !0 }).catch(() => {});\n                    try {',b'let acquired=false;\n                    try { await voiceMute({muteOnly:true});acquired=true;')
    fragment=once(fragment,b'await voiceMute({ muteOnly: !1 }).catch(() => {});',b'if(acquired)await voiceMute({muteOnly:false}).catch(()=>{});')
    return once(ported,b'htRenderMessage169=Ive;',b'(function(){'+lang+fragment+b'})();htRenderMessage169=Ive;')
