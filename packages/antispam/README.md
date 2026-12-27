# Antispam (`@shepherdjerred/antispam`)

First-party console service (bun runtime).

- **Tailnet host:** `antispam.tailnet-1a49.ts.net`
- **Port:** `7470` (smoke: `17470`)
- **Database:** postgres

## Verification

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/antispam
```

## Endpoints

- `GET /healthz` — liveness probe
- `GET /readyz` — readiness probe
- `GET /metrics` — Prometheus metrics
