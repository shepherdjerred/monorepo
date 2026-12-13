"""Orthographic trayside views of the private meshes, with no browser or GPU needed."""

from hashlib import sha256
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image, ImageColor

PAINT = dict(polania="#d8d6cf", saxony="#414751", crimea="#d6a42b", rusviet="#b8352b", nordic="#31689b")
KINDS = ("worker", "mech", "mill", "mine", "armory", "monument", "recruit", "star", "cube", "pawn")
SIZE = 256


def turned(profile, sides):
    """Closed horizontal rings. Their radii can describe a lathed pawn or a chamfered cube."""
    angle = np.arange(sides) * (2 * np.pi / sides) + np.pi / sides
    rings = [[(r * np.cos(a), y, r * np.sin(a)) for a in angle] for y, r in profile]
    faces = []
    for n in range(len(rings) - 1):
        for i in range(sides):
            a, b = n * sides + i, n * sides + (i + 1) % sides
            faces.extend(((a, a + sides, b), (b, a + sides, b + sides)))
    for i in range(1, sides - 1):
        end = (len(rings) - 1) * sides
        faces.extend(((0, i, i + 1), (end, end + i + 1, end + i)))
    return trimesh.Trimesh(np.reshape(rings, (-1, 3)), faces, process=False)


def piece(root, faction, kind):
    if kind == "cube":
        return turned([(0, 0.65), (0.065, 0.715), (0.91, 0.715), (0.975, 0.65)], 4)
    if kind == "pawn":
        return turned(
            [
                (0, 0.33),
                (0.04, 0.37),
                (0.105, 0.36),
                (0.15, 0.31),
                (0.19, 0.28),
                (0.32, 0.20),
                (0.48, 0.145),
                (0.59, 0.14),
                (0.62, 0.205),
                (0.67, 0.21),
                (0.70, 0.14),
                (0.76, 0.16),
                (0.83, 0.185),
                (0.91, 0.162),
                (0.975, 0.09),
                (1, 0.015),
            ],
            40,
        )
    if kind in ("worker", "mech"):
        key = f"{kind}_{faction}"
    elif kind in ("recruit", "star"):
        key = f"token_{kind}"
    else:
        key = f"struct_{kind}"
    scene = trimesh.load(root / "models" / f"{key}.glb", force="scene", process=False)
    return scene.to_geometry()


def normalized(v):
    v = np.array(v, dtype=float)
    return v / np.linalg.norm(v)


def raster(mesh, kind, paint):
    size = SIZE * 2
    eye = normalized((1, 0.65, 0.38) if kind == "mine" else (0.58, 0.62, 1))
    right = normalized(np.cross([0, 1, 0], eye))
    up = np.cross(eye, right)
    vertices = np.asarray(mesh.vertices) @ np.stack((right, -up, eye)).T
    lo, hi = vertices[:, :2].min(axis=0), vertices[:, :2].max(axis=0)
    vertices[:, :2] = (vertices[:, :2] - (lo + hi) / 2) * ((size - 28) / max(hi - lo)) + size / 2
    triangles = vertices[mesh.faces]
    material = getattr(mesh.visual, "material", None)
    albedo = getattr(material, "baseColorTexture", None)
    texture = np.asarray(albedo.convert("RGB"), dtype=np.float32) if albedo is not None else None
    uv = getattr(mesh.visual, "uv", None)
    paint = np.array(ImageColor.getrgb(paint))
    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    depth = np.full((size, size), -np.inf)
    light = normalized((-0.55, 1, 0.80))
    # Draw a two-sided silhouette: several flat wooden exports explicitly duplicate their faces.
    for idx, ((ax, ay, az), (bx, by, bz), (cx, cy, cz)) in enumerate(triangles):
        x0, y0 = np.floor(triangles[idx, :, :2].min(axis=0)).astype(int)
        x1, y1 = np.ceil(triangles[idx, :, :2].max(axis=0)).astype(int) + 1
        det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(det) < 0.001:
            continue
        y, x = np.ogrid[y0:y1, x0:x1]
        a = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det
        b = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det
        c = 1 - a - b
        z = a * az + b * bz + c * cz
        region = depth[y0:y1, x0:x1]
        mask = (a >= 0) & (b >= 0) & (c >= 0) & (z > region)
        if not mask.any():
            continue
        region[mask] = z[mask]
        n = mesh.face_normals[idx]
        n = n if np.dot(n, eye) >= 0 else -n
        diffuse = 0.64 + 0.5 * max(0, np.dot(n, light))
        gloss = 24 * max(0, np.dot(n, normalized(light + eye))) ** 12
        color = paint
        if texture is not None and uv is not None:
            coords = np.stack((a[mask], b[mask], c[mask]), axis=-1) @ uv[mesh.faces[idx]]
            tx = np.rint(np.mod(coords[:, 0], 1) * (texture.shape[1] - 1)).astype(int)
            ty = np.rint((1 - np.mod(coords[:, 1], 1)) * (texture.shape[0] - 1)).astype(int)
            sampled = texture[ty, tx]
            color = sampled if kind == "mech" else paint * (0.70 + 0.36 * sampled.mean(axis=1, keepdims=True) / 255)
        pixels = rgba[y0:y1, x0:x1]
        pixels[mask, :3] = np.clip(color * diffuse + gloss, 0, 255)
        pixels[mask, 3] = 255
    return Image.fromarray(rgba).resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def prepare_mat_miniatures(output: Path):
    assets = {}
    for faction, paint in PAINT.items():
        for kind in KINDS:
            key = f"mat_pieces/{faction}/{kind}"
            path = output / f"{key}.webp"
            path.parent.mkdir(parents=True, exist_ok=True)
            raster(piece(output, faction, kind), kind, paint).save(path, lossless=True, method=6, exact=True)
            assets[key] = dict(
                path=f"{key}.webp", width=SIZE, height=SIZE, sha256=sha256(path.read_bytes()).hexdigest()
            )
    return assets
