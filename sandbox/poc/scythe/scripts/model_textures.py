"""Bake the original Unity color and tangent-space textures into existing glTF bindings."""

from __future__ import annotations

import io
import json
import struct

import numpy as np
from PIL import Image, ImageFilter


def hd_texture(image: Image.Image, edge: int, *, normal: bool) -> Image.Image:
    scale = max(1.0, edge / max(image.size))
    size = tuple(round(n * scale) for n in image.size)
    if not normal:
        scaled = image.convert("RGBA").resize(size, Image.Resampling.LANCZOS)
        color = scaled.convert("RGB").filter(ImageFilter.UnsharpMask(radius=1, percent=45, threshold=3))
        color.putalpha(scaled.getchannel("A"))
        return color

    # Unity DXT5nm stores X in alpha and Y in green. Reconstruct the positive Z
    # hemisphere before interpolation; interpolating encoded RGBA changes lighting.
    source = np.asarray(image.convert("RGBA"), dtype=np.float32) / 127.5 - 1
    x, y = source[:, :, 3], source[:, :, 1]
    z = np.sqrt(np.maximum(0, 1 - x * x - y * y))
    vectors = np.stack([x, y, z], axis=-1)
    vectors /= np.linalg.norm(vectors, axis=-1, keepdims=True)
    resized = np.stack(
        [np.asarray(Image.fromarray(vectors[:, :, i]).resize(size, Image.Resampling.LANCZOS)) for i in range(3)],
        axis=-1,
    )
    resized[:, :, 2] = np.maximum(0, resized[:, :, 2])
    length = np.linalg.norm(resized, axis=-1, keepdims=True)
    resized = np.divide(resized, length, out=np.zeros_like(resized), where=length > 0)
    resized[length[:, :, 0] == 0] = (0, 0, 1)
    return Image.fromarray(np.rint((resized + 1) * 127.5).astype(np.uint8))


def replace_model_textures(glb: bytes, color: Image.Image | None, normal: Image.Image | None) -> bytes:
    """Replace only the embedded images. Accessors, bindings and mesh buffer bytes stay intact."""
    if color is None and normal is None:
        return glb
    json_size = struct.unpack_from("<I", glb, 12)[0]
    asset = json.loads(glb[20 : 20 + json_size])
    binary = glb[28 + json_size :]
    (material,) = asset["materials"]
    bindings = (material["pbrMetallicRoughness"].get("baseColorTexture"), material.get("normalTexture"))
    replacements = {}
    for binding, image in zip(bindings, (color, normal), strict=True):
        if (image is None) != (binding is None):
            raise ValueError("The model texture bindings do not match its declared Unity sources")
        if image is not None:
            source = asset["textures"][binding["index"]]["source"]
            view_index = asset["images"][source]["bufferView"]
            encoded = io.BytesIO()
            image.save(encoded, format="PNG")
            replacements[view_index] = encoded.getvalue()

    packed = bytearray()
    views = asset["bufferViews"]
    for index in sorted(range(len(views)), key=lambda index: views[index].get("byteOffset", 0)):
        view = views[index]
        offset = view.get("byteOffset", 0)
        content = replacements.get(index)
        if content is None:
            content = binary[offset : offset + view["byteLength"]]
        view["byteOffset"] = len(packed)
        view["byteLength"] = len(content)
        packed.extend(content)
        packed.extend(bytes(-len(packed) % 4))
    asset["buffers"][0]["byteLength"] = len(packed)
    header = json.dumps(asset, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    return (
        struct.pack("<4sIII4s", b"glTF", 2, 28 + len(header) + len(packed), len(header), b"JSON")
        + header
        + struct.pack("<I4s", len(packed), b"BIN\0")
        + packed
    )
