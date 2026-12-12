# @shepherdjerred/security

Attack surface mapping, security verification coverage, findings (`SEC-<number>`),
scan history, and security learnings for first-party repositories.

The package is a Hub module: Hub mounts its server half at `/api/security` and
its browser pages at `/security`. It owns its own PostgreSQL database, so it
lives as a standalone workspace package rather than inside `alert-dashboard`.

## Exports

| Subpath        | Contents                                                                      | Consumers                              |
| -------------- | ----------------------------------------------------------------------------- | -------------------------------------- |
| `./contract`   | Zod wire schemas, enums, `SEC-N` identifier helpers, and tRPC input contracts | `toolkit security`, Hub UI, Hub server |
| `./router`     | `SecurityRouter`, the tRPC router type (type-only)                            | Typed tRPC clients                     |
| `./hub-server` | `createSecurityHubServer(options)` and `createSecurityFixtureHubServer()`     | Hub's `src/modules/security/` adapter  |
| `./hub-client` | `securityHubClient` (Hub `ClientModule`) and `SecurityPages`                  | Hub's `src/modules/security/` adapter  |
| `./hub-search` | URL search param schemas for Security pages                                   | Hub's route tree                       |

## Architecture

Layer boundaries are enforced by `architecture.config.ts` and verified by
`src/architecture-boundaries.test.ts`:

- `shared/`: Wire contracts, enums, and tRPC envelopes (no domain/persistence/HTTP/browser imports).
- `domain/`: Pure functions for key derivation, tile tone & coverage computation, and staleness matching.
- `infrastructure/`: `SecurityRepository` interface, Prisma 7 (`PrismaPg`) implementation, and in-memory repository.
- `server/`: Service orchestration, tRPC router, Hono SSE stream (`/events/stream`), Tailscale viewer attribution, and fixture seeding.
- `client/`: Browser UI and search param parsers (imports `#shared/contract.ts` only).

## Database and Checks

Set `SECURITY_DATABASE_URL` (defaults to `postgres://postgres@127.0.0.1:5471/security`).

```bash
bunx turbo run generate build typecheck lint test --filter=@shepherdjerred/security
bun run verify:extended -- --filter=@shepherdjerred/security
```
