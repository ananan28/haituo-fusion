"""Keep previously linked Windows/macOS SQLCipher credentials read-only on upgrade."""
from pathlib import Path


def attach(raw):
    def replace_once(old, new):
        nonlocal raw
        if raw.count(old) != 1:
            raise ValueError('Unexpected pinned Signal profile compatibility anchor: '+repr(old[:60]))
        raw = raw.replace(old, new, 1)

    path = Path(__file__).with_name('existing-profile-key.cjs')
    helper = path.read_bytes()
    head = b'module.exports='
    if helper.count(head) != 1:
        raise ValueError('Unexpected profile compatibility export')
    helper = b'(function(){' + helper.replace(head, b'return ') + b'\n})()'
    # Fy receives the very configDir passed to SQLCipher; do not reconstruct it
    # from flags/appData, and do not interrogate any other user's profile.
    retry="""()=>f.dialog.showMessageBoxSync({type:'warning',message:'未能解锁原 Signal 账号',detail:'请确认使用原来的 macOS 用户并解锁登录钥匙串。点重试后，若系统询问是否允许海拓访问原钥匙串项目，请核实请求方后自行决定。退出会保留原数据。',buttons:['退出','重试解锁'],defaultId:0,cancelId:0})===1""".encode()
    # Never send known pre-SQL failures to the generic destructive reset dialog.
    replace_once(b'const Ry=async e=>{Wy=!1,',"""const Ry=async e=>{if(process.platform==='darwin'&&e?.code==='HAITUO_EXISTING_PROFILE'){const stage=e.stage||'PROFILE_READ';Z.error('Existing profile open stopped: '+stage);f.dialog.showMessageBoxSync({type:'error',message:'原 Signal 账号未能打开',detail:'诊断码：'+stage+'。已保留数据库和账号配置，请退出并把这个诊断码反馈给海拓。',buttons:['退出'],defaultId:0,cancelId:0});f.app.exit(1);return}Wy=!1,""".encode())
    replace_once(b'let t;try{t=Py()}catch(t){try{await Ev.initialize',
                 b'let t;try{const prev='+helper+b'(process.platform,e,ud,f.safeStorage,require(\x60node:fs\x60),require(\x60node:path\x60),'+retry+b');t=prev===null?Py():prev}catch(t){if(t?.code===\x60HAITUO_EXISTING_PROFILE\x60)return {ok:false,error:t};try{await Ev.initialize')
    replace_once(b'const Xu=\x60org.whispersystems.${ne.name}\x60;', b'const Xu=\x60com.haituo.desktop.v2029\x60;')
    return raw
