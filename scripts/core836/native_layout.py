"""Bind the donor's staging and installer checks to the signed Signal 8.38 layout."""
import hashlib

def binding(target):
    return '@signalapp/libsignal-client-'+{'macos':'darwin','windows':'win32'}[target]

def configure(api,target):
    names=api['REQUIRED_NATIVE_MODULES']
    if names!=['@signalapp/sqlcipher','@signalapp/libsignal-client','@signalapp/ringrtc']:
        raise ValueError('Unexpected native requirements in pinned donor')
    names[1]=binding(target)

def verify(app, lock, target):
    pinned={k:h for k,(size,h) in lock['platformArchives'][target]['unpacked'].items() if k.endswith('.node')}
    actual={p.relative_to(app).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
            for p in (app/'node_modules').rglob('*.node')}
    if actual!=pinned or not any(k.startswith('node_modules/'+binding(target)+'/') for k in actual):
        raise ValueError('Native module set or bytes differ from verified official '+target+' distribution')
