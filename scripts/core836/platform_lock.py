"""Resolve platform-specific official bytes; never normalize input line endings."""
import json
from pathlib import Path
import sys


def load(target=None):
    lock=json.loads(Path(__file__).with_name('lock.json').read_bytes())
    target=target or ('windows' if sys.platform=='win32' else 'macos')
    lock['upstream'].update(lock['platformArchives'][target].get('overrides',{}))
    return lock
