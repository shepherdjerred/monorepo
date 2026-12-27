# Finance (`@shepherdjerred/finance`)

First-party web service (bun runtime).

- **Tailnet host:** `finance.tailnet-1a49.ts.net`
- **Port:** `7495` (smoke: `17495`)
- **Database:** postgres

## Verification

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/finance
```

## Endpoints

- `GET /healthz` — liveness probe
- `GET /readyz` — readiness probe
- `GET /metrics` — Prometheus metrics
