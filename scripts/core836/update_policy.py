"""Haituo ships Signal inside a complete installer, never as an independent update."""
import hashlib
import json


def production(raw, pinned):
    if hashlib.sha256(raw).hexdigest() != pinned:
        raise ValueError('Unexpected upstream production configuration')
    marker = b'"updatesEnabled": true'
    if raw.count(marker) != 1 or json.loads(raw).get('updatesEnabled') is not True:
        raise ValueError('Unexpected upstream update policy')
    return raw.replace(marker, b'"updatesEnabled": false')
