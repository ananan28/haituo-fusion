"""Derive a complete platform lock from an official Signal desktop distribution.

The official archive is the only source of truth for the core bytes: this walks the
Electron ASAR header, hashes every payload the port consumes, and prints the diff
against the currently pinned release so renamed content-hashed chunks surface as a
build failure instead of a silent missing file later.
"""
from __future__ import annotations
import argparse, base64, hashlib, json, pathlib, shutil, struct, subprocess, sys, tempfile, time

P = pathlib.Path
HERE = P(__file__).resolve().parent
ROOT = HERE.parents[1]
SEVEN = shutil.which('7z') or shutil.which('7za') or r'C:\Program Files\7-Zip\7z.exe'
CONSUMED = ('bundles/', 'config/')


def read(path: P, attempts: int = 60) -> bytes:
    """Windows Search and Defender hold freshly extracted archives without share-delete."""
    for _ in range(attempts):
        try:
            return path.read_bytes()
        except PermissionError:
            time.sleep(1)
    raise PermissionError('File remains locked: ' + str(path))


def sha256(path: P) -> str:
    return hashlib.sha256(read(path)).hexdigest()


def payload_from_installer(archive: P, dest: P) -> P:
    """Official Windows builds are NSIS; the app tree lives in one nested 7z archive."""
    done = dest / 'resources'
    if (done / 'app.asar').is_file() and (done / 'app.asar.unpacked').is_dir():
        # A large extracted ASAR can stay open in Windows Search long enough to block
        # the delete; the completed read-only payload is still safe to survey.
        print('Reusing extracted payload:', done)
        return done
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    if archive.suffix.lower() == '.exe':
        # Different 7-Zip NSIS handlers expose the nested archive at the requested
        # path or inside an extracted $PLUGINSDIR, so locate it rather than assume.
        subprocess.run([SEVEN, 'x', '-y', '-o' + str(dest), str(archive),
                        '$PLUGINSDIR/app-64.7z'], check=True)
        nested = next(iter(sorted(dest.rglob('app-64.7z'))), None)
        if nested:
            subprocess.run([SEVEN, 'x', '-y', '-o' + str(dest), str(nested)], check=True)
            return done
        sys.exit('No app-64.7z payload inside ' + str(archive))
    subprocess.run([SEVEN, 'x', '-y', '-o' + str(dest), str(archive)], check=True)
    resources = dest / 'resources'
    if (resources / 'app.asar').is_file():
        return resources
    app = next(iter(sorted(p for p in dest.rglob('*.app') if p.name.startswith('Signal'))))
    return app / 'Contents' / 'Resources'


def walk_asar(asar: P):
    raw = read(asar)
    _, header_size, _, string_size = struct.unpack_from('<4I', raw)
    base = 8 + header_size
    if not 16 + string_size <= base <= len(raw):
        raise ValueError('Bad ASAR header')
    tree = json.loads(raw[16:16 + string_size])['files']
    packed, unpacked = {}, {}
    def visit(node, prefix):
        for name, item in node.items():
            if name in ('', '.', '..') or any(c in name for c in '/\\:\x00'):
                raise ValueError('Invalid ASAR path: ' + name)
            rel = prefix + name
            if 'files' in item:
                visit(item['files'], rel + '/')
                continue
            if 'link' in item:
                raise ValueError('Unexpected ASAR link: ' + rel)
            if item.get('unpacked'):
                native = asar.parent / 'app.asar.unpacked' / rel
                unpacked[rel] = [native.stat().st_size, sha256(native)]
            else:
                packed[rel] = (base + int(item['offset']), int(item['size']),
                               bool(item.get('executable')))
    visit(tree, '')
    return raw, base, packed, unpacked


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--archive', type=P, required=True)
    ap.add_argument('--target', choices=['macos', 'windows'], required=True)
    ap.add_argument('--version', required=True)
    ap.add_argument('--scratch', type=P, default=ROOT / '.build/core-src')
    ap.add_argument('--out', type=P, default=ROOT / '.build/lock-survey.json')
    a = ap.parse_args()

    if not a.archive.is_file():
        sys.exit('Missing archive: ' + str(a.archive))
    entry = {'file': a.archive.name,
             'url': 'https://updates.signal.org/desktop/' + a.archive.name,
             'bytes': a.archive.stat().st_size,
             'sha256': sha256(a.archive),
             'sha512_b64': base64.b64encode(hashlib.sha512(read(a.archive)).digest()).decode()}

    dest = a.scratch / a.version / a.target
    root = payload_from_installer(a.archive, dest)
    asar = root / 'app.asar'
    if not asar.is_file():
        sys.exit('No app.asar under ' + str(root))
    entry['asarSha256'] = sha256(asar)
    raw, base, packed, unpacked = walk_asar(asar)

    app = dest / 'app'
    if app.exists():
        try:
            shutil.rmtree(app)
        except OSError:
            app = dest / 'app-rerun'
            if app.exists():
                shutil.rmtree(app)
    app.mkdir(parents=True)
    for rel, (start, size, executable) in packed.items():
        if not base <= start <= start + size <= len(raw):
            raise ValueError('Bad ASAR offset: ' + rel)
        target = app / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw[start:start + size])
        if executable:
            target.chmod(0o755)
    for rel in unpacked:
        src = root / 'app.asar.unpacked' / rel
        dst = app / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(read(src))

    upstream = {rel: [size, sha256(app / rel)] for rel, (_, size, _) in packed.items()
                if rel.startswith(CONSUMED)}
    meta = json.loads((app / 'package.json').read_bytes())
    survey = {'version': a.version, 'target': a.target, 'archive': entry,
              'packageVersion': meta['version'],
              'libsignal': meta['dependencies']['@signalapp/libsignal-client'],
              'electronDeclared': meta.get('devDependencies', {}).get('electron'),
              'asarBytes': len(raw), 'upstream': upstream, 'unpacked': unpacked,
              'allPacked': sorted(packed)}
    a.out.write_text(json.dumps(survey, indent=1), encoding='utf8')

    old = json.loads((HERE / 'lock.json').read_bytes())
    print('archive       ', entry['file'], entry['bytes'], entry['sha256'][:16])
    print('asar          ', len(raw), entry['asarSha256'][:16])
    print('packaged      ', meta['version'], 'libsignal', survey['libsignal'],
          'electron', survey['electronDeclared'])
    print('pinned was    ', old['signal'], 'libsignal', old['libsignal'], 'electron', old['electron'])
    print('unpacked      ', len(unpacked), 'files; asar files', len(packed))
    previous = set(old['upstream'])
    if a.target == 'windows':
        previous |= set(old['platformArchives']['windows'].get('overrides', {}))
    current = set(upstream)
    for rel in sorted(previous - current):
        print('GONE   ', rel)
    for rel in sorted(current - previous):
        print('NEW    ', rel)
    changed = [rel for rel in sorted(previous & current)
               if old['upstream'].get(rel, (None, unpacked.get(rel, (None, None))[1]))[1] != upstream[rel][1]]
    print('UNCHANGED', len(previous & current) - len(changed), 'REHASHED', len(changed))
    for rel in changed:
        print('   *', rel)
    print('survey ->', a.out)


if __name__ == '__main__':
    main()
