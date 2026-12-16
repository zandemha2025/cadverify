"""Conservative STEP unit profile shared with the offline Fusion test archive."""

import re

_START = re.compile(rb"'|/\*")
_ASSIGNMENT = re.compile(rb"GLOBAL_UNIT_ASSIGNED_CONTEXT\(\((#\d+(?:,#\d+)*)\)\)")
_LENGTH = (b"LENGTH_UNIT()", b"NAMED_UNIT(*)", b"SI_UNIT(.MILLI.,.METRE.)")


def _structural_bytes(raw: bytes) -> bytes:
    # Quoted strings and comments can contain semicolons and unit names.
    # Consecutive quoted segments also consume STEP's doubled apostrophes.
    data = bytearray(raw)
    start = 0
    while token := _START.search(raw, start):
        close = b"'" if token.group() == b"'" else b"*/"
        end = raw.find(close, token.end())
        if end < 0:
            return b""
        start = end + len(close)
        data[token.start() : start] = b" " * (start - token.start())
    return b"".join(bytes(data).upper().split())


def assigned_millimetres(raw: bytes) -> bool:
    """Require explicit millimetre lengths in each reported unit context."""
    data = _structural_bytes(raw)
    if not data.startswith(b"ISO-10303-21;HEADER;") or not data.endswith(b"ENDSEC;END-ISO-10303-21;"):
        return False
    header, marker, body = data.partition(b";ENDSEC;DATA;")
    if not marker or b"LENGTH_UNIT" in header or b"GLOBAL_UNIT_ASSIGNED_CONTEXT" in header:
        return False
    lengths = set()
    contexts = []
    for block in body.split(b";"):
        if b"LENGTH_UNIT" in block:
            item = re.fullmatch(rb"(#\d+)=\((.*)\)", block)
            if not item or item[1] in lengths:
                return False
            declaration = item[2]
            for unit in _LENGTH:
                if declaration.count(unit) != 1:
                    return False
                declaration = declaration.replace(unit, b"")
            if declaration:
                return False
            lengths.add(item[1])
        if b"GLOBAL_UNIT_ASSIGNED_CONTEXT" in block:
            assigned = _ASSIGNMENT.findall(block)
            if len(assigned) != 1 or block.count(b"GLOBAL_UNIT_ASSIGNED_CONTEXT") != 1:
                return False
            contexts.append(assigned[0].split(b","))
    return bool(contexts) and all(sum(ref in lengths for ref in row) == 1 for row in contexts)
