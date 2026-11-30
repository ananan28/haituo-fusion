#!/usr/bin/env python3
"""Rename-tolerant anchor engine for the Haituo patch layer.

Signal's bundles are minified and esbuild picks different letters for module locals in every build, so a
patch layer written against one release cannot be found again in the next by plain text search. Two kinds
of text do survive a rebuild: string literals and property names (esbuild does not mangle object keys) and
the statement structure around them. This module turns an anchor written in one build's spelling into a
matcher that accepts any build's spelling:

  * an identifier of at most four characters that is not a keyword, not a property (no leading dot) and
    not an object key (no trailing colon) becomes a name wildcard of one to four characters,
  * a semicolon becomes optional, because the formatter that pretty-printed our copy added semicolons the
    publisher's bytes never had,
  * a content-hashed chunk name (./chunks/log.std-BxHXWNJw.js) matches any hash,
  * everything else must match byte for byte.

Matching is piecewise rather than regular-expression based so it can be accelerated with a literal probe:
the longest literal piece is located with str.find and only its surroundings are tested. A regular
expression with this many wildcards over a ten megabyte bundle is far too slow to run on every build.
"""
import re

MAX_LOCAL_NAME = 4
NAME_WIDTH = (1, 4)          # characters a name wildcard can consume
HASH_WIDTH = (5, 25)         # characters a chunk hash wildcard can consume ("-BxHXWNJw" .. )
HASHED = re.compile(r"-[A-Za-z0-9_]{6,10}\.js$")
IDENT = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")
NAME_ANY = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]{0,%d}" % (MAX_LOCAL_NAME - 1))
HASH_ANY = re.compile(r"[A-Za-z0-9_-]{4,24}")
KEYWORDS = set("""return if else for while do function var let const new delete typeof instanceof void this
null true false in of class extends super switch case default break continue try catch finally throw yield
await async export import from as with debugger static get set undefined NaN Infinity window global
document process require module exports __dirname arguments Math JSON Object Array String Number Boolean
Date RegExp Error Promise Map Set WeakMap Symbol Reflect Proxy Buffer console setTimeout setInterval
clearTimeout clearInterval queueMicrotask requestAnimationFrame performance navigator location fetch
Headers Response Request URL URLSearchParams TextEncoder TextDecoder Intl isFinite encodeURI
encodeURIComponent self parent top frames localStorage sessionStorage Image Event CustomEvent NodeList
HTMLElement FormData Blob File FileReader WebSocket Worker crypto screen history devicePixelRatio
querySelector addEventListener removeEventListener""".split())


def _is_ident_char(char):
    return bool(char) and (char.isalnum() or char in "_$")


def compile(text):
    """Anchor text -> pieces, each one of ("lit", s) ("name",) ("hash",) ("optsemi",)."""
    pieces = []

    def push(literal):
        if not literal:
            return
        if pieces and pieces[-1][0] == "lit":
            pieces[-1] = ("lit", pieces[-1][1] + literal)
        else:
            pieces.append(("lit", literal))

    index = 0
    while index < len(text):
        char = text[index]
        if char == "`":
            end = text.find("`", index + 1)
            end = len(text) if end == -1 else end
            body = text[index + 1:end]
            hashed = HASHED.search(body)
            push("`")
            if hashed:
                push(body[:hashed.start()])
                pieces.append(("hash", ""))
                push(".js")
            else:
                push(body)
            push("`")
            index = end + 1
            continue
        word = IDENT.match(text, index)
        if word:
            name = word.group(0)
            after = text[word.end():word.end() + 1]
            before = text[index - 1] if index else ""
            spread = text[index - 3:index] == "..."
            if (name not in KEYWORDS and (before != "." or spread) and after != ":"
                    and len(name) <= MAX_LOCAL_NAME):
                pieces.append(("name", ""))
            else:
                push(name)
            index = word.end()
            continue
        if char == ";":
            pieces.append(("optsemi", ""))
            index += 1
            continue
        push(char)
        index += 1
    return pieces


def match_at(text, pieces, start):
    """End offset if the pieces match beginning exactly at start, otherwise -1."""
    i = start
    for kind, value in pieces:
        if kind == "lit":
            if not text.startswith(value, i):
                return -1
            i += len(value)
        elif kind == "optsemi":
            if text.startswith(";", i):
                i += 1
        elif kind == "name":
            if _is_ident_char(text[i - 1:i]):
                return -1
            m = NAME_ANY.match(text, i)
            if not m or _is_ident_char(text[m.end():m.end() + 1]):
                return -1
            i = m.end()
        elif kind == "hash":
            m = HASH_ANY.match(text, i)
            if not m:
                return -1
            i = m.end()
        else:
            raise ValueError("unknown anchor piece %r" % (kind,))
    return i


def _probe(pieces):
    """Index of the longest literal piece and that literal."""
    best = (0, "")
    for index, (kind, value) in enumerate(pieces):
        if kind == "lit" and len(value) > len(best[1]):
            best = (index, value)
    return best


def _widths_before(pieces, index):
    """Exact literal length, and the smallest and largest length the variable pieces can add."""
    literal = 0
    var_min = 0
    var_max = 0
    for kind, value in pieces[:index]:
        if kind == "lit":
            literal += len(value)
        elif kind == "name":
            var_min += NAME_WIDTH[0]
            var_max += NAME_WIDTH[1]
        elif kind == "hash":
            var_min += HASH_WIDTH[0]
            var_max += HASH_WIDTH[1]
        elif kind == "optsemi":
            var_max += 1
    return literal, var_min, var_max


def find_all(text, anchor, limit=4):
    """Every [start, end) pair where the anchor matches inside text. Stops after limit + 1."""
    pieces = anchor if isinstance(anchor, list) else compile(anchor)
    probe_index, needle = _probe(pieces)
    if len(needle) < 10:
        raise ValueError("anchor has no literal run of 10 characters to search for")
    literal, var_min, var_max = _widths_before(pieces, probe_index)
    hits = []
    tried = set()
    pos = text.find(needle)
    while pos != -1:
        for start in range(pos - literal - var_max, pos - literal - var_min + 1):
            if start < 0 or start in tried:
                continue
            tried.add(start)
            end = match_at(text, pieces, start)
            if end != -1:
                hits.append((start, end))
                if len(hits) > limit:
                    return hits
        pos = text.find(needle, pos + 1)
    return hits


def find_unique(text, anchor):
    """(start, end) when the anchor matches exactly once; AnchorError otherwise. Never a silent guess."""
    hits = find_all(text, anchor)
    if not hits:
        raise AnchorError("anchor not found in the official bundle")
    if len(hits) > 1:
        raise AnchorError("anchor matches %d places, it is not specific enough" % len(hits))
    return hits[0]


class AnchorError(Exception):
    pass


if __name__ == "__main__":
    build_a = "let G=require(`electron`);if(G.object(e.https)){r.cacheOptions={...e.cacheOptions};}else{q()}"
    build_b = "let W=require(`electron`);if(W.object(e.https)){r.cacheOptions={...e.cacheOptions}}else{k()}"
    start, end = find_unique(build_b, "G.object(e.https)){r.cacheOptions={...e.cacheOptions}")
    assert build_b[start:end] == "W.object(e.https)){r.cacheOptions={...e.cacheOptions}", build_b[start:end]
    chunk_a = "const t=require(`./chunks/log.std-BxHXWNJw.js`),n=require(`./chunks/emoji.std-Crs2Ponm.js`);"
    chunk_b = "const t=require(`./chunks/log.std-DgdL2tWA.js`),n=require(`./chunks/mini-1CPyQIfq.js`);"
    found = find_all(chunk_b, compile("require(`./chunks/log.std-BxHXWNJw.js`)"))
    assert len(found) == 1, found
    assert find_all(chunk_b, "require(`./chunks/emoji.std-Crs2Ponm.js`)") == [], "chunk name is not stable"
    assert len(find_all(build_b + build_b, ".cacheOptions={...e.cacheOptions}}else{")) == 2, "duplicate detection"
    print("signal-anchor self test passed")
