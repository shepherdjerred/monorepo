# Glitter Context

`@shepherdjerred/glitter-context` defines the canonical, language-neutral
schemas, validators, and loaders for Glitter people, style cards, relationship
history, current relationships, lore, and derived-data generation state.

Live friend-group JSON documents are **not** stored in this public repository.
They live in private SeaweedFS S3 under `s3://glitter-discord-corpus/context/current/`
(with immutable versioned copies under `context/snapshots/<version>/`), verified
against a SHA-256 `manifest.json`. Synthetic fixtures live under `test/fixtures/`
for CI validation and local tests only.

## Runtime loading

Load live context from private S3 or a local directory:

```ts
import {
  loadGlitterContextFromS3,
  resolveGlitterContextS3ConfigFromEnv,
} from "@shepherdjerred/glitter-context";

const bundle = await loadGlitterContextFromS3(
  resolveGlitterContextS3ConfigFromEnv(),
);

const context = bundle.getFriendContext({
  message: "What happened with Alice and Bob on Summit Trail?",
  mentionedDiscordUserIds: [],
  characterBudget: 8000,
  maxLoreSections: 6,
});

console.log(context.contextText);
```

- `@shepherdjerred/glitter-context` — `parseGlitterContextBundle`,
  `parseGlitterGraphBundle`, `loadGlitterContextFromDir`,
  `loadGlitterContextFromS3`, `loadGlitterGraphFromS3`,
  `publishGlitterContextToS3`, `createFriendContextResolver`, and
  `styleCardToPromptContext`.
- `@shepherdjerred/glitter-context/schema` — strict Zod schemas and types.
- `@shepherdjerred/glitter-context/fixtures` — explicit synthetic test fixture
  loader (`loadSyntheticGlitterContext`, `loadSyntheticGlitterGraph`), never
  used as a silent production fallback.

Python schema validation runs via `uv run --locked --script python/validate_context.py`
(defaults to `test/fixtures/`, or pass `--dir <path>` to validate any directory).

## Just-in-time friend context

`contextText` is the only prompt-ready projection and never exceeds
`characterBudget`. The result also exposes typed resolution, relationship, and
lore-section records for provenance and testing. Name and alias matches are
exact inside message text; `resolvePersonReference` additionally provides
deterministic prefix matching with explicit `matched`, `ambiguous`, and
`unmatched` results. Lore is split into stable timeline sections, ranked by
person and lexical relevance, deduplicated, and included whole rather than
silently clipped.

## Weekly refresh

Temporal's paused-by-default `glitter-context-refresh-weekly` schedule reads
the current context corpus from `s3://glitter-discord-corpus/context/current/`
and the verified Discord corpus snapshot from SeaweedFS. It refreshes eligible
cards, validates structured output, and publishes validated updates back to
private S3 (`context/snapshots/<version>/` + `context/current/` + `manifest.json`)
without committing private dossiers to public Git.
