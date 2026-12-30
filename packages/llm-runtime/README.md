# `@shepherdjerred/llm-runtime`

Shared AI SDK LLM runtime providing validated structured outputs, provider
credential helpers, moderation, audio transcription, decision schemas, and
usage accounting.

## Exports

- `.` — `createLlmRuntime`, `generateValidatedObject`, `createTextModeration`,
  `createAudioTranscription`, `webSearchTool`, `createCodexConfig`, and
  decision schemas/errors.
- `./usage` — token breakdown parsing and aggregation helpers.
- `./batch` — batch execution helpers.
- `./credentials` — `providerCredentialsFromEnv` and `requireCredentialsFor`.
- `./take-workload-keys` — workload key helpers.

## Commands

```bash
bun run build
bun run typecheck
bun run test
bun run lint
```
