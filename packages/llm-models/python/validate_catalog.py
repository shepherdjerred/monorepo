#!/usr/bin/env -S uv run --locked --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "pydantic>=2.0",
# ]
# ///
"""Validate catalog.json with Pydantic — the Python view of the shared LLM model catalog.

This proves the language-neutral JSON is consumable from Python. Other Python
tools can import these models or copy the loader.
Run: `uv run packages/llm-models/python/validate_catalog.py`
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, Field, TypeAdapter, model_validator

CATALOG_PATH = Path(__file__).resolve().parent.parent / "src" / "catalog.json"


class LongContextSurcharge(BaseModel):
    model_config = {"extra": "forbid"}
    thresholdInputTokens: int = Field(ge=0)
    inputMultiplier: float = Field(gt=0)
    outputMultiplier: float = Field(gt=0)


class CacheWriteByTtl(BaseModel):
    """Per-TTL cache-write prices, where the provider charges by bucket."""

    model_config = {"extra": "forbid", "populate_by_name": True}
    ttl_5m: float | None = Field(default=None, ge=0, alias="5m")
    ttl_30m: float | None = Field(default=None, ge=0, alias="30m")
    ttl_1h: float | None = Field(default=None, ge=0, alias="1h")
    ttl_12h: float | None = Field(default=None, ge=0, alias="12h")


class ServiceTierMultipliers(BaseModel):
    """Whole-turn multipliers for non-standard billing tiers."""

    model_config = {"extra": "forbid"}
    priority: float | None = Field(default=None, gt=0)
    fast: float | None = Field(default=None, gt=0)
    ultrafast: float | None = Field(default=None, gt=0)
    batch: float | None = Field(default=None, gt=0)
    flex: float | None = Field(default=None, gt=0)
    incentivized: float | None = Field(default=None, ge=0)


class ServerToolPricing(BaseModel):
    """USD per request, NOT per 1M -- these are counted, not measured."""

    model_config = {"extra": "forbid"}
    webSearchPerRequest: float | None = Field(default=None, ge=0)


class TextPricing(BaseModel):
    model_config = {"extra": "forbid"}
    modality: Literal["text"]
    input: float = Field(ge=0)
    output: float = Field(ge=0)
    cachedInput: float | None = Field(default=None, ge=0)
    cacheRead: float | None = Field(default=None, ge=0)
    cacheWrite: float | None = Field(default=None, ge=0)
    cacheWriteByTtl: CacheWriteByTtl | None = None
    # USD per 1M audio tokens, for models that bill audio separately (OpenAI Realtime).
    audioInput: float | None = Field(default=None, ge=0)
    cachedAudioInput: float | None = Field(default=None, ge=0)
    audioOutput: float | None = Field(default=None, ge=0)
    serviceTierMultipliers: ServiceTierMultipliers | None = None
    serverToolPricing: ServerToolPricing | None = None
    longContextSurcharge: LongContextSurcharge | None = None


class ImagePricing(BaseModel):
    model_config = {"extra": "forbid"}
    modality: Literal["image"]
    perImage: float = Field(ge=0)
    inputPerMillionTokens: float = Field(ge=0)


class AudioDurationPricing(BaseModel):
    model_config = {"extra": "forbid"}
    modality: Literal["audio_duration"]
    perHourUsd: float = Field(ge=0)
    minBillableSeconds: float | None = Field(default=None, ge=0)


class AudioGenerationPricing(BaseModel):
    model_config = {"extra": "forbid"}
    modality: Literal["audio_generation"]
    perMillionInputChars: float | None = Field(default=None, ge=0)
    audioOutputPerMillionTokens: float | None = Field(default=None, ge=0)
    textInputPerMillionTokens: float | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _requires_a_rate(self) -> AudioGenerationPricing:
        if (
            self.perMillionInputChars is None
            and self.audioOutputPerMillionTokens is None
            and self.textInputPerMillionTokens is None
        ):
            msg = "audio_generation pricing requires at least one rate"
            raise ValueError(msg)
        return self


class FreePricing(BaseModel):
    model_config = {"extra": "forbid"}
    modality: Literal["free"]


Pricing = Annotated[
    TextPricing | ImagePricing | AudioDurationPricing | AudioGenerationPricing | FreePricing,
    Field(discriminator="modality"),
]


class PricingPeriod(BaseModel):
    """One time-bounded pricing override for the half-open interval [effectiveFrom, effectiveUntil)."""

    model_config = {"extra": "forbid"}
    effectiveFrom: AwareDatetime | None = None
    effectiveUntil: AwareDatetime | None = None
    pricing: Pricing
    reason: str = Field(min_length=1)

    @model_validator(mode="after")
    def _validate_bounds(self) -> PricingPeriod:
        if self.effectiveFrom is None and self.effectiveUntil is None:
            msg = "pricingPeriod requires at least one of effectiveFrom/effectiveUntil"
            raise ValueError(msg)
        if (
            self.effectiveFrom is not None
            and self.effectiveUntil is not None
            and self.effectiveFrom >= self.effectiveUntil
        ):
            msg = "pricingPeriod effectiveFrom must be earlier than effectiveUntil"
            raise ValueError(msg)
        return self


class Capabilities(BaseModel):
    model_config = {"extra": "forbid"}
    inputModalities: list[Literal["text", "image", "audio", "video"]]
    outputModalities: list[Literal["text", "image", "audio", "embedding"]]
    tools: bool
    structuredOutputs: bool
    webSearch: bool
    reasoning: bool
    supportsTemperature: bool
    supportsTopP: bool
    maxTokens: int | None = Field(default=None, gt=0)
    adaptiveThinking: bool | None = None
    effortTiers: list[str] | None = None


class AcceptedPrice(BaseModel):
    """One reviewed divergence: what upstream published, and what we kept."""

    model_config = {"extra": "forbid"}
    upstream: float = Field(ge=0)
    catalog: float = Field(ge=0)


class AcceptedUpstreamPricing(BaseModel):
    """A divergence a human reviewed and decided to keep.

    Each field records the pair, so the acceptance lapses if either the
    upstream value or the catalog value it was paired with changes.
    """

    model_config = {"extra": "forbid"}
    input: AcceptedPrice | None = None
    output: AcceptedPrice | None = None
    reason: str = Field(min_length=1)
    # Aware, not bare `datetime`: this is an instant, and plain `datetime`
    # accepts a naive local time that the JSON Schema's RFC 3339 `date-time`
    # and the TypeScript view both reject. An expiry ambiguous by hours cannot
    # decide whether a divergence is still accepted.
    expiresAt: AwareDatetime

    @model_validator(mode="after")
    def _requires_a_price(self) -> AcceptedUpstreamPricing:
        # Acceptances are matched per field, so a block with neither price can
        # never suppress anything. It would sit in the catalog carrying a reason
        # and an expiry, reading like a decision that was made while the
        # divergence it names keeps re-alerting. Omit the block instead.
        if self.input is None and self.output is None:
            msg = "acceptedUpstreamPricing needs at least one of input/output"
            raise ValueError(msg)
        return self


ModelEndpoint = Literal["language", "embedding", "image", "decisions"]


class NativeRoute(BaseModel):
    """How to reach this model on its first-party provider.

    `provider` is the transport, which is not always the creator: Claude served
    through Vertex would carry provider "google" with the entry's own provider
    still "anthropic".
    """

    model_config = {"extra": "forbid"}
    provider: Literal["openai", "anthropic", "google"]
    modelId: str = Field(min_length=1)
    endpoint: ModelEndpoint | None = None
    endpoints: list[ModelEndpoint] | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def _exactly_one_endpoint_shape(self) -> NativeRoute:
        if (self.endpoint is None) == (self.endpoints is None):
            msg = "NativeRoute requires exactly one of endpoint or endpoints"
            raise ValueError(msg)
        if self.endpoints is not None and len(set(self.endpoints)) != len(self.endpoints):
            msg = "NativeRoute endpoints must be unique"
            raise ValueError(msg)
        return self


class NativeSdkRoute(BaseModel):
    model_config = {"extra": "forbid"}
    modelId: str = Field(min_length=1)


class Routes(BaseModel):
    model_config = {"extra": "forbid"}
    native: NativeRoute | None = None
    claudeAgentSdk: NativeSdkRoute | None = None
    codexSdk: NativeSdkRoute | None = None


class ModelEntry(BaseModel):
    model_config = {"extra": "forbid"}
    id: str = Field(min_length=1)
    # Who made and bills the model; a superset of the NativeRoute transports.
    provider: Literal["openai", "anthropic", "google", "xai", "meta", "groq"]
    # Priced but never called: no routes, and the runtime refuses it.
    pricingOnly: Literal[True] | None = None
    apiEquivalentModel: str | None = Field(default=None, min_length=1)
    pricingAliases: list[Annotated[str, Field(min_length=1)]] | None = Field(default=None, min_length=1)
    displayName: str = Field(min_length=1)
    description: str | None = None
    pricing: Pricing
    pricingPeriods: list[PricingPeriod] | None = None
    contextWindow: int | None = Field(default=None, gt=0)
    pinnedContextWindow: bool | None = None
    acceptedUpstreamPricing: AcceptedUpstreamPricing | None = None
    capabilities: Capabilities
    routes: Routes
    status: Literal["current", "preview", "deprecated"]
    category: str | None = None

    @model_validator(mode="after")
    def pricing_only_has_no_routes(self) -> ModelEntry:
        routes = self.routes
        if self.pricingOnly and (
            routes.native is not None or routes.claudeAgentSdk is not None or routes.codexSdk is not None
        ):
            raise ValueError(f"pricingOnly model {self.id!r} must declare no routes")
        if self.pricingPeriods:
            intervals: list[tuple[float, float]] = []
            for period in self.pricingPeriods:
                if period.pricing.modality != self.pricing.modality:
                    msg = (
                        f"model {self.id!r} pricingPeriod modality "
                        f"{period.pricing.modality!r} != {self.pricing.modality!r}"
                    )
                    raise ValueError(msg)
                start = period.effectiveFrom.timestamp() if period.effectiveFrom is not None else float("-inf")
                end = period.effectiveUntil.timestamp() if period.effectiveUntil is not None else float("inf")
                intervals.append((start, end))
            intervals.sort()
            for index in range(1, len(intervals)):
                if intervals[index][0] < intervals[index - 1][1]:
                    raise ValueError(f"model {self.id!r} has overlapping pricingPeriods")
        return self


CatalogAdapter = TypeAdapter(dict[str, ModelEntry])


def load_catalog(path: Path = CATALOG_PATH) -> dict[str, ModelEntry]:
    """Load and validate the catalog, including pricing-alias uniqueness."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    catalog = CatalogAdapter.validate_python(raw)
    ids = set(catalog)
    for key, entry in catalog.items():
        if key != entry.id:
            raise ValueError(f"catalog key {key!r} != entry.id {entry.id!r}")
        if entry.apiEquivalentModel is not None and (
            entry.apiEquivalentModel == entry.id or entry.apiEquivalentModel not in catalog
        ):
            raise ValueError(
                f"model {entry.id!r} apiEquivalentModel {entry.apiEquivalentModel!r} "
                "must refer to another catalog entry"
            )
        for alias in entry.pricingAliases or []:
            if alias in ids:
                raise ValueError(f"pricing alias {alias!r} duplicates a model ID or alias")
            ids.add(alias)
    return catalog


def main() -> int:
    catalog = load_catalog()
    by_provider: dict[str, int] = {}
    for entry in catalog.values():
        by_provider[entry.provider] = by_provider.get(entry.provider, 0) + 1
    print(f"OK: {len(catalog)} models validated from {CATALOG_PATH}")
    for provider in sorted(by_provider):
        print(f"  {provider}: {by_provider[provider]}")
    if not {"openai", "anthropic", "google"}.issubset(by_provider):
        print("ERROR: not all three providers are represented", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
