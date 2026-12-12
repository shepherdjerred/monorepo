# ts-mc docs constraints

Starlight docs for `https://docs.ts-mc.net`. `README.md` owns the content
triage record and analytics wiring.

- Player-facing pages only. Do not reintroduce internal infrastructure
  documentation; homelab docs live in `packages/docs/wiki`.
- World border figures must match the native borders in
  `packages/the-storm/server/owned/plugins/TheStorm/world.yml` (sizes are
  diameters); recheck them when the docs change.
- Live map links go to `livemap.ts-mc.net`.
- Keep the `world_downloads.md` filename: it preserves the old MkDocs URL.
- The head script `https://t.sjer.red/t.js` must keep the attributes
  `scripts/checks/check-analytics-sites.ts` verifies.

```bash
bun run build
bun run typecheck
bun run lint
```
