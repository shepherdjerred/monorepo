# `@shepherdjerred/facet-protocol`

Canonical wire protocol, recurrence engine, conformance vectors, design tokens,
and cross-language codegen (TypeScript, Swift, C#, Rust) for Facet / TaskNotes.

## Exports

- `.` — generated TypeScript protocol types and schemas (`generated/index.ts`).
- `./recurrence` — recurrence evaluation helpers.
- `./conformance/*` — shared JSON conformance test vectors and schema.
- `./presentation/*` — design tokens, color palettes, feedback, and audio
  assets.

## Commands

```bash
bun run generate
bun run build
bun run typecheck
bun run test
bun run lint
```
