"""Run a supervised baseline on a verified server-movement export."""

from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import torch
from torch import Tensor, nn

HEADS = {"move": 9, "jump": 2, "sneak": 2, "sprint": 2}


@dataclass(frozen=True)
class Manifest:
    features: tuple[str, ...]
    split: dict[str, str]
    files_sha256: dict[str, str]

    @classmethod
    def read(cls, root: Path) -> Manifest:
        raw = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
        if (
            raw["schema"] != 1
            or raw["provenance"] != "server-movement-v1"
            or raw["action"] != HEADS
            or raw["masked_actions"] != ["attack", "use"]
        ):
            raise ValueError("expected a server-movement v1 export with masked combat actions")
        return cls(tuple(raw["features"]), raw["split"], raw["files_sha256"])


def read_split(root: Path, manifest: Manifest, name: str) -> tuple[Tensor, dict[str, Tensor]]:
    filename = f"{name}.jsonl"
    content = (root / filename).read_bytes()
    if hashlib.sha256(content).hexdigest() != manifest.files_sha256[filename]:
        raise ValueError(f"movement data checksum mismatch for {filename}")
    observations = []
    labels: dict[str, list[int]] = {head: [] for head in HEADS}
    for line in content.splitlines():
        segment = json.loads(line)
        if manifest.split.get(segment["match"]) != name:
            raise ValueError("movement match assigned to a different split")
        for sample in segment["samples"]:
            observation, action = sample["observation"], sample["action"]
            if (
                len(observation) != len(manifest.features)
                or action.keys() != HEADS.keys()
                or sample["observation_tick"] != sample["tick"] - 1
            ):
                raise ValueError("invalid movement sample")
            observations.append(observation)
            for head, size in HEADS.items():
                if type(action[head]) is not int or not 0 <= action[head] < size:
                    raise ValueError(f"invalid movement label for {head}")
                labels[head].append(action[head])
    inputs = torch.tensor(observations, dtype=torch.float32)
    if not observations or not torch.isfinite(inputs).all() or (inputs.abs() > 1).any():
        raise ValueError(f"empty or invalid observations for {name}")
    return inputs, {head: torch.tensor(values) for head, values in labels.items()}


def baseline(root: Path, *, epochs: int, seed: int) -> dict[str, object]:
    manifest = Manifest.read(root)
    if not 1 <= epochs <= 20:
        raise ValueError("epochs must be between 1 and 20")
    train_x, train_y = read_split(root, manifest, "train")
    validation = read_split(root, manifest, "validation")
    test = read_split(root, manifest, "test")
    torch.manual_seed(seed)
    model = nn.ModuleDict({head: nn.Linear(train_x.shape[1], size) for head, size in HEADS.items()})
    optimizer = torch.optim.Adam(model.parameters(), lr=0.01)
    for _ in range(epochs):
        for batch in torch.randperm(len(train_x)).split(256):
            optimizer.zero_grad()
            loss = torch.stack(
                [
                    nn.functional.cross_entropy(layer(train_x[batch]), train_y[head][batch])
                    for head, layer in model.items()
                ]
            ).mean()
            loss.backward()
            optimizer.step()

    def scores(split: tuple[Tensor, dict[str, Tensor]]) -> dict[str, object]:
        inputs, targets = split
        with torch.no_grad():
            return {
                "samples": len(inputs),
                "accuracy": {
                    head: float((layer(inputs).argmax(1) == targets[head]).float().mean())
                    for head, layer in model.items()
                },
                "train_majority_accuracy": {
                    head: float((targets[head] == train_y[head].bincount().argmax()).float().mean())
                    for head in HEADS
                },
            }

    return {
        "epochs": epochs,
        "seed": seed,
        "train_samples": len(train_x),
        "validation": scores(validation),
        "test": scores(test),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--seed", type=int, default=17)
    args = parser.parse_args()
    print(json.dumps(baseline(args.dataset, epochs=args.epochs, seed=args.seed), indent=2))


if __name__ == "__main__":
    main()
