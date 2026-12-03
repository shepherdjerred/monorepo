#!/usr/bin/env -S uv run --python 3.12 --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "torch>=2.3.0",
#   "spandrel>=0.4.0",
#   "pillow>=10.0.0",
#   "numpy>=1.26.0",
# ]
# ///
"""Batch AI upscaler using RealESRGAN_x2plus via PyTorch MPS (Apple Silicon) + spandrel.

Maintains a SHA-256 incremental cache in <assets_dir>/upscale_cache.json so repeated runs
are near-instant. Keeps weights in ~/.cache/scythe-upscaler/.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
import spandrel
import torch
from PIL import Image

MODEL_URL = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth"
WEIGHTS_CACHE = Path.home() / ".cache/scythe-upscaler/RealESRGAN_x2plus.pth"


def ensure_weights() -> Path:
    if WEIGHTS_CACHE.exists() and WEIGHTS_CACHE.stat().st_size > 10_000_000:
        return WEIGHTS_CACHE
    WEIGHTS_CACHE.parent.mkdir(parents=True, exist_ok=True)
    tmp = WEIGHTS_CACHE.with_suffix(".tmp")
    print(f"Downloading RealESRGAN_x2plus weights to {WEIGHTS_CACHE} ...")
    urllib.request.urlretrieve(MODEL_URL, tmp)
    tmp.replace(WEIGHTS_CACHE)
    return WEIGHTS_CACHE


def pick_device() -> torch.device:
    if torch.backends.mps.is_available():
        return torch.device("mps")
    if torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("cpu")


def load_model(device: torch.device) -> Any:
    weights_path = ensure_weights()
    descriptor = spandrel.ModelLoader().load_from_file(weights_path)
    descriptor.eval().to(device)
    return descriptor


def upscale_rgb_tiled(
    model_desc: Any,
    rgb_img: Image.Image,
    device: torch.device,
    tile_size: int = 512,
    tile_pad: int = 32,
) -> Image.Image:
    scale: int = getattr(model_desc, "scale", 2)
    arr = np.asarray(rgb_img, dtype=np.float32) / 255.0
    h, w, _ = arr.shape
    tensor = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0)

    out_h = h * scale
    out_w = w * scale
    output = np.zeros((out_h, out_w, 3), dtype=np.float32)

    tiles_x = math.ceil(w / tile_size)
    tiles_y = math.ceil(h / tile_size)

    with torch.no_grad():
        for ty in range(tiles_y):
            for tx in range(tiles_x):
                ofs_x = tx * tile_size
                ofs_y = ty * tile_size
                in_x0 = max(ofs_x - tile_pad, 0)
                in_y0 = max(ofs_y - tile_pad, 0)
                in_x1 = min(ofs_x + tile_size + tile_pad, w)
                in_y1 = min(ofs_y + tile_size + tile_pad, h)

                patch = tensor[:, :, in_y0:in_y1, in_x0:in_x1].to(device)
                pred = model_desc(patch).clamp(0.0, 1.0).squeeze(0).permute(1, 2, 0).cpu().numpy()

                crop_x0 = (ofs_x - in_x0) * scale
                crop_y0 = (ofs_y - in_y0) * scale
                valid_w = min(tile_size, w - ofs_x) * scale
                valid_h = min(tile_size, h - ofs_y) * scale

                dst_x0 = ofs_x * scale
                dst_y0 = ofs_y * scale
                output[dst_y0 : dst_y0 + valid_h, dst_x0 : dst_x0 + valid_w] = pred[
                    crop_y0 : crop_y0 + valid_h, crop_x0 : crop_x0 + valid_w
                ]

    out_u8 = np.clip(np.round(output * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(out_u8, mode="RGB")


def upscale_image_rgba(
    model_desc: Any,
    img: Image.Image,
    device: torch.device,
    target_max_dim: int | None = None,
) -> Image.Image:
    rgba = img.convert("RGBA")
    rgb = rgba.convert("RGB")
    alpha = rgba.getchannel("A")
    has_transparency = alpha.getextrema()[0] < 255

    up_rgb = upscale_rgb_tiled(model_desc, rgb, device=device)
    if has_transparency:
        up_alpha = alpha.resize(up_rgb.size, Image.Resampling.LANCZOS)
        out = up_rgb.convert("RGBA")
        out.putalpha(up_alpha)
    else:
        out = up_rgb.convert("RGBA")

    if target_max_dim is not None and max(out.width, out.height) > target_max_dim:
        out.thumbnail((target_max_dim, target_max_dim), Image.Resampling.LANCZOS)
    return out


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def run_batch(jobs_file: Path, cache_file: Path) -> None:
    jobs = json.loads(jobs_file.read_text(encoding="utf-8"))
    cache: dict[str, dict[str, Any]] = (
        json.loads(cache_file.read_text(encoding="utf-8")) if cache_file.exists() else {}
    )

    pending = []
    for job in jobs:
        src = Path(job["src"])
        dst = Path(job["dst"])
        target_max = job.get("maxDim")
        src_hash = sha256_bytes(src.read_bytes())
        cache_key = f"{src.as_posix()}->{dst.as_posix()}|max={target_max}"
        cached = cache.get(cache_key)
        if (
            cached is not None
            and cached.get("srcSha256") == src_hash
            and dst.exists()
            and cached.get("dstSha256") == sha256_bytes(dst.read_bytes())
        ):
            continue
        pending.append((job, cache_key, src_hash))

    if not pending:
        print(f"AI Upscaler: all {len(jobs)} assets cached and up to date.")
        return

    device = pick_device()
    print(f"AI Upscaler: running RealESRGAN_x2plus on {device} for {len(pending)}/{len(jobs)} images...")
    model_desc = load_model(device)

    for idx, (job, cache_key, src_hash) in enumerate(pending, start=1):
        src = Path(job["src"])
        dst = Path(job["dst"])
        fmt = job.get("format", "WEBP")
        target_max = job.get("maxDim")
        with Image.open(src) as im:
            out = upscale_image_rgba(model_desc, im, device=device, target_max_dim=target_max)
        dst.parent.mkdir(parents=True, exist_ok=True)
        if fmt == "WEBP":
            out.save(dst, format="WEBP", quality=92, method=4)
        else:
            out.save(dst, format="PNG")
        cache[cache_key] = {
            "srcSha256": src_hash,
            "dstSha256": sha256_bytes(dst.read_bytes()),
            "width": out.width,
            "height": out.height,
        }
        if idx % 10 == 0 or idx == len(pending):
            print(f"  Upscaled {idx}/{len(pending)}: {dst.name} ({out.width}x{out.height})")

    cache_file.write_text(json.dumps(cache, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()
    run_batch(args.jobs, args.cache)


if __name__ == "__main__":
    main()
