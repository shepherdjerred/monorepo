# Mailbox (`@shepherdjerred/mailbox`)

First-party web service (bun runtime).

- **Tailnet host:** `mailbox.tailnet-1a49.ts.net`
- **Port:** `7496` (smoke: `17496`)
- **Database:** postgres

## Verification

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/mailbox
```

## Endpoints

- `GET /healthz` — liveness probe
- `GET /readyz` — readiness probe
- `GET /metrics` — Prometheus metrics
