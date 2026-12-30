# glitter

Static single-page site at [ppl.glitter-boys.com](https://ppl.glitter-boys.com)
that renders an interactive force-directed graph (D3 v7) of the Glitter Boys
friend group: people as nodes, relationships as labeled edges. The page has
controls for charge/link-distance sliders and label toggling; bidirectional
relationships are styled distinctly.

## Data source

Live graph data (`people.json` and `relationships.json`) lives in private
SeaweedFS S3 under `s3://glitter-discord-corpus/context/current/`, verified
against `manifest.json` via [`@shepherdjerred/glitter-context`](../glitter-context/).
Real friend-group data is never committed to this public repository.

- `bun run build` (`--skip-context-data`) — builds the public static app shell
  (`index.html`, `link-layout.js`, `errors.js`) for CI archives. Delivery syncs
  the shell to `s3://glitter-boys-ppl` with `extraExcludes: ["context-data.js"]`
  so the live `context-data.js` object is preserved without exposing private S3
  credentials to CI.
- `bun run build:s3` (`--s3`) — fetches verified live `people.json` and
  `relationships.json` from private S3 (using `GLITTER_CONTEXT_S3_*`,
  `DISCORD_ARCHIVE_S3_*`, `AWS_*`, or `--profile seaweedfs`) and emits
  `dist/context-data.js`. Fails loudly if credentials are missing or S3 fails.
- `bun run build:fixture` (`--fixture`) — explicitly builds a local preview
  `dist/context-data.js` from `@shepherdjerred/glitter-context/fixtures`
  synthetic data.

## Structure

- `public/index.html` — D3 rendering page consuming `globalThis.GLITTER_CONTEXT`
- `public/link-layout.js` — parallel edge offset layout
- `scripts/build.ts` — static shell + S3/fixture `dist/context-data.js` builder
- `test/build.test.ts` — asserts current-relationship projection and link layout

## Commands

```bash
bun run build          # build static shell dist/ (CI & Delivery archive)
bun run build:s3       # build full dist/ with live context-data.js from private S3
bun run build:fixture  # build local preview dist/ with synthetic fixtures
bun run test           # vitest unit tests
bun run lint           # oxlint + architecture checks
bun run typecheck      # tsc --noEmit
bun run deploy         # bun ../../scripts/release/deploy-site.ts glitter
```
