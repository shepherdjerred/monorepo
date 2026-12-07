# @shepherdjerred/agent-identity

Shared zero-database TypeScript library for canonical agent identity across the monorepo: Zod 4 wire contracts, injectable environment detection, `x-agent-identity` header codecs, and a native-`fetch` HTTP client for pushing to the Central Agent Registry (`packages/agents`).

## Modules

| Module      | Purpose                                                                                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema.ts` | Canonical Zod 4 schemas (`AgentEnvelopeSchema`, `AgentMetadataSchema`, `AgentWorktreeReportSchema`, `AgentLinkInputSchema`, header codecs).                                                    |
| `detect.ts` | Pure, injectable environment detection (`isAgentEnvironment`, `detectNativeSession`, `detectEffort`, `detectSessionFile`, `detectHarnessVersion`, `normalizeMachineId`, `buildAgentEnvelope`). |
| `client.ts` | Lightweight, zero-dependency `AgentsRegistryClient` for strict or `bestEffort` server-to-server push to `packages/agents`.                                                                     |
| `index.ts`  | Barrel re-export of all public schemas, types, detection helpers, and the registry client.                                                                                                     |

## Subpath exports

- `@shepherdjerred/agent-identity` — full API
- `@shepherdjerred/agent-identity/schema` — Zod 4 schemas and header codecs (browser-safe)
- `@shepherdjerred/agent-identity/detect` — pure environment detection helpers
- `@shepherdjerred/agent-identity/client` — native-`fetch` registry push client

## Development

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/agent-identity
```
