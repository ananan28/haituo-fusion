"""Stage official Signal inputs separately; never overwrite a working 1.6.9 shell.
Usage: python scripts/core836/stage.py /path/to/extracted/upstream/app
"""
import argparse
import hashlib
import json
import pathlib
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
LOCK = json.loads((pathlib.Path(__file__).with_name('lock.json')).read_bytes())


def verified(path, expected, size=None):
    data = path.read_bytes()
    actual = hashlib.sha256(data).hexdigest()
    if actual != expected or (size is not None and len(data) != size):
        raise ValueError(f'{path.name}: expected {expected}, got {actual}')
    return data


def stage(upstream):
    for rel, digest in LOCK['sealed'].items():
        verified(ROOT / 'src/app' / rel, digest)
    scratch = ROOT / '.build' / 'core-port'
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        dest = pathlib.Path(tmp) / 'signal'
        for rel, (size, digest) in LOCK['upstream'].items():
            data = verified(upstream / rel, digest, size)
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        final = scratch / LOCK['signal']
        if final.exists():
            for rel, (size, digest) in LOCK['upstream'].items():
                verified(final / rel, digest, size)
        else:
            dest.rename(final)
    print(f"Verified {len(LOCK['sealed'])} baseline files and {len(LOCK['upstream'])} Signal inputs. "
          "Staged only; installer and migrated application NOT verified.")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('upstream', type=pathlib.Path)
    stage(parser.parse_args().upstream)
