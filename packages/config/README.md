# `@shepherdjerred/config`

Layered Zod-typed configuration resolver (`flag -> env -> file -> default`)
returning both resolved values and provenance.

## Exports

- `defineConfig(options)` — creates a typed resolver from key definitions and
  configured sources (`flag`, `env`, `file`, `default`).
- `formatConfigDump(keys)` — formats resolved configuration for startup
  diagnostics, redacting `sensitive` keys as SHA-256 digests.

See `AGENTS.md` for resolution invariants and layer boundaries.

## Commands

```bash
bun run build
bun run typecheck
bun run test
bun run lint
```
