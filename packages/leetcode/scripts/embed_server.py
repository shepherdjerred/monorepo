#!/usr/bin/env -S uv run --locked --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["mlx-embedding-models", "transformers<5", "einops", "numpy"]
# ///
"""Self-contained MLX embedding server for packages/leetcode."""

import importlib
import json
import os
import sys
import warnings

import numpy as np

os.environ["TQDM_DISABLE"] = "1"
os.environ["TRANSFORMERS_NO_ADVISORY_WARNINGS"] = "1"
warnings.filterwarnings("ignore")

_stderr = sys.stderr
with open(os.devnull, "w") as quiet_stderr:
    sys.stderr = quiet_stderr
    try:
        embedding_mod = importlib.import_module("mlx_embedding_models.embedding")
        model = embedding_mod.EmbeddingModel.from_registry("bge-m3")
    finally:
        sys.stderr = _stderr
print(json.dumps({"ready": True}), flush=True)

for raw_line in sys.stdin:
    line = raw_line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        texts: list[str] = req["texts"]
        max_chars = 800
        expanded: list[str] = []
        index_map: list[int] = []
        for i, t in enumerate(texts):
            if len(t) <= max_chars:
                expanded.append(t)
                index_map.append(i)
            else:
                for j in range(0, len(t), max_chars):
                    expanded.append(t[j : j + max_chars])
                    index_map.append(i)
        with open(os.devnull, "w") as quiet_stderr:
            sys.stderr = quiet_stderr
            try:
                raw_embeddings = model.encode(expanded)
            finally:
                sys.stderr = _stderr
        num_originals = len(texts)
        result: list[list[float]] = []
        for orig_idx in range(num_originals):
            sub_indices = [j for j, mapped in enumerate(index_map) if mapped == orig_idx]
            if len(sub_indices) == 1:
                result.append(raw_embeddings[sub_indices[0]].tolist())
            else:
                avg = np.mean([raw_embeddings[j] for j in sub_indices], axis=0)
                avg = avg / np.linalg.norm(avg)
                result.append(avg.tolist())
        print(json.dumps({"embeddings": result}), flush=True)
    except Exception as e:
        print(json.dumps({"error": str(e)}), flush=True)
