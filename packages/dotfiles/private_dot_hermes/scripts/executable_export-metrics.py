#!/usr/bin/env python3
"""Push cumulative Hermes session cost/token counters from ~/.hermes/state.db
to the homelab tailnet OTLP/HTTP metrics receiver (alloy-gateway:4319).

Emits llm_external_cost_usd_total and llm_external_tokens_total labeled by
tool="hermes", workload=<source>, provider, model (and type for tokens).
Fail-open on network errors so it never interferes with Hermes.
"""

from __future__ import annotations

import json
import os
import pathlib
import socket
import sqlite3
import sys
import time
import urllib.request
from typing import Any

OTLP_URL = os.environ.get(
    "LLM_EXTERNAL_METRICS_URL",
    "https://otlp-metrics.tailnet-1a49.ts.net/v1/metrics",
)
DB_PATH = pathlib.Path.home() / ".hermes" / "state.db"


def attr(key: str, value: str) -> dict[str, Any]:
    return {"key": key, "value": {"stringValue": str(value)}}


def query_rows() -> list[dict[str, Any]]:
    con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True, timeout=5.0)
    try:
        rows = con.execute(
            """
            SELECT
                COALESCE(NULLIF(s.source, ''), 'unknown') AS workload,
                COALESCE(NULLIF(u.billing_provider, ''), NULLIF(s.billing_provider, ''), 'unknown') AS provider,
                COALESCE(NULLIF(u.model, ''), NULLIF(s.model, ''), 'unknown') AS model,
                MIN(COALESCE(u.first_seen, s.started_at, 0)) AS first_seen,
                SUM(COALESCE(NULLIF(u.actual_cost_usd, 0), u.estimated_cost_usd, 0)) AS cost_usd,
                SUM(COALESCE(u.input_tokens, 0)) AS input_tokens,
                SUM(COALESCE(u.output_tokens, 0)) AS output_tokens,
                SUM(COALESCE(u.cache_read_tokens, 0)) AS cache_read_tokens,
                SUM(COALESCE(u.cache_write_tokens, 0)) AS cache_write_tokens
            FROM session_model_usage u
            LEFT JOIN sessions s ON s.id = u.session_id
            WHERE COALESCE(u.input_tokens, 0)
                + COALESCE(u.output_tokens, 0)
                + COALESCE(u.cache_read_tokens, 0)
                + COALESCE(u.cache_write_tokens, 0) > 0
            GROUP BY 1, 2, 3
            """
        ).fetchall()
    finally:
        con.close()
    out: list[dict[str, Any]] = []
    for row in rows:
        out.append(
            {
                "workload": str(row[0]),
                "provider": str(row[1]),
                "model": str(row[2]),
                "first_seen": float(row[3] or 0),
                "cost_usd": float(row[4] or 0),
                "input": int(row[5] or 0),
                "output": int(row[6] or 0),
                "cache_read": int(row[7] or 0),
                "cache_write": int(row[8] or 0),
            }
        )
    return out


def build_payload(rows: list[dict[str, Any]]) -> dict[str, Any]:
    now_ns = str(int(time.time() * 1_000_000_000))
    cost_points: list[dict[str, Any]] = []
    token_points: list[dict[str, Any]] = []
    for row in rows:
        first_seen = float(row["first_seen"])
        start_ns = str(int((first_seen if first_seen > 0 else time.time()) * 1_000_000_000))
        base_attrs = [
            attr("tool", "hermes"),
            attr("workload", str(row["workload"])),
            attr("provider", str(row["provider"])),
            attr("model", str(row["model"])),
        ]
        cost_usd = float(row["cost_usd"])
        if cost_usd > 0:
            cost_points.append(
                {
                    "attributes": base_attrs,
                    "startTimeUnixNano": start_ns,
                    "timeUnixNano": now_ns,
                    "asDouble": cost_usd,
                }
            )
        for token_type in ("input", "output", "cache_read", "cache_write"):
            val = int(row[token_type])
            if val > 0:
                token_points.append(
                    {
                        "attributes": [*base_attrs, attr("type", token_type)],
                        "startTimeUnixNano": start_ns,
                        "timeUnixNano": now_ns,
                        "asInt": str(val),
                    }
                )

    metrics: list[dict[str, Any]] = []
    if cost_points:
        metrics.append(
            {
                "name": "llm_external_cost_usd_total",
                "description": "Cumulative external LLM cost exported from Hermes state.db",
                "unit": "USD",
                "sum": {
                    "aggregationTemporality": 2,
                    "isMonotonic": True,
                    "dataPoints": cost_points,
                },
            }
        )
    if token_points:
        metrics.append(
            {
                "name": "llm_external_tokens_total",
                "description": "Cumulative external LLM tokens exported from Hermes state.db",
                "unit": "1",
                "sum": {
                    "aggregationTemporality": 2,
                    "isMonotonic": True,
                    "dataPoints": token_points,
                },
            }
        )

    return {
        "resourceMetrics": [
            {
                "resource": {
                    "attributes": [
                        attr("service.name", "hermes-metrics-exporter"),
                        attr("service.instance.id", socket.gethostname()),
                    ]
                },
                "scopeMetrics": [{"scope": {"name": "hermes-state-db"}, "metrics": metrics}],
            }
        ]
    }


def main() -> int:
    if not DB_PATH.exists():
        return 0
    rows = query_rows()
    payload = build_payload(rows)
    if "--dry-run" in sys.argv:
        print(json.dumps(payload, indent=2)[:2000])
        return 0
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        OTLP_URL,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            if "--verbose" in sys.argv:
                print("POST", OTLP_URL, resp.status)
    except Exception as exc:
        if "--verbose" in sys.argv:
            print("WARN:", exc, file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
