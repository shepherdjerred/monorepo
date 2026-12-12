"""Read Bukkit's first-played long from a bounded Java player-data file."""

import gzip
import io
import struct
from pathlib import Path

MAX_PLAYER_BYTES = 16 * 1024 * 1024
_FIXED_WIDTH = {1: 1, 2: 2, 3: 4, 4: 8, 5: 4, 6: 8}
_ARRAY_WIDTH = {7: 1, 11: 4, 12: 8}


class Reader:
    def __init__(self, data: bytes):
        self.stream = io.BytesIO(data)

    def read(self, size: int) -> bytes:
        if not 0 <= size <= len(self.stream.getbuffer()) - self.stream.tell():
            raise ValueError("Invalid or truncated player NBT")
        return self.stream.read(size)

    def number(self, kind: str) -> int:
        return struct.unpack(">" + kind, self.read(struct.calcsize(kind)))[0]

    def name(self) -> bytes:
        return self.read(self.number("H"))

    def tags(self):
        while (tag := self.number("B")) != 0:
            yield tag, self.name()

    def skip(self, tag: int, depth: int = 0) -> None:
        if depth > 64:
            raise ValueError("Player NBT nesting limit exceeded")
        if tag in _FIXED_WIDTH:
            self.read(_FIXED_WIDTH[tag])
        elif tag in _ARRAY_WIDTH:
            self.read(self.number("i") * _ARRAY_WIDTH[tag])
        elif tag == 8:
            self.name()
        elif tag == 9:
            child, count = self.number("B"), self.number("i")
            if not 0 <= count <= MAX_PLAYER_BYTES or (child == 0 and count):
                raise ValueError("Invalid player NBT list")
            if child in _FIXED_WIDTH:
                self.read(count * _FIXED_WIDTH[child])
            else:
                for _ in range(count):
                    self.skip(child, depth + 1)
        elif tag == 10:
            for child, _ in self.tags():
                self.skip(child, depth + 1)
        else:
            raise ValueError("Unknown player NBT tag")


def first_played(path: Path) -> int | None:
    with gzip.open(path, "rb") as source:
        data = source.read(MAX_PLAYER_BYTES + 1)
    if len(data) > MAX_PLAYER_BYTES:
        raise ValueError("Player NBT exceeds size limit")
    reader = Reader(data)
    if reader.number("B") != 10:
        raise ValueError("Player NBT root is not a compound")
    reader.name()
    timestamps = []
    for tag, name in reader.tags():
        if (tag, name) != (10, b"bukkit"):
            reader.skip(tag)
            continue
        for child, key in reader.tags():
            if (child, key) == (4, b"firstPlayed"):
                timestamps.append(reader.number("q"))
            else:
                reader.skip(child)
    if len(timestamps) > 1 or reader.stream.read(1):
        raise ValueError("Player NBT has duplicate first-played fields or trailing bytes")
    return timestamps[0] if timestamps and timestamps[0] > 0 else None
