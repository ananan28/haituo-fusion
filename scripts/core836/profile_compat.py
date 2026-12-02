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
    replace_once(b'let t;try{t=Ny()}catch(t){try{await Ev.initialize',
                 b'let t;try{const prev='+helper+b'(process.platform,e,ud,f.safeStorage,require(\x60node:fs\x60),require(\x60node:path\x60));t=prev===null?Ny():prev}catch(t){if(t?.code===\x60HAITUO_EXISTING_PROFILE\x60)return {ok:false,error:t};try{await Ev.initialize')
    replace_once(b'const Xu=\x60org.whispersystems.${ne.name}\x60;', b'const Xu=\x60com.haituo.desktop.v2029\x60;')
    return raw
