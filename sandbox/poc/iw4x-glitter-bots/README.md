# IW4x Glitter Bots (Sandbox)

Personal local tool that generates custom **Bot Warfare v2.3.0** personalities
(`bots.txt`, lazy per-category phrase banks in `scriptdata/glitter_chat/`, and
`scripts/mp/glitter_personalities.gsc`) for IW4x dedicated servers from
`packages/glitter-context`, plus an optional local live LLM RCon chat bridge
(`gpt-6-luna`).

Lives in `sandbox/poc/` outside the monorepo workspace and CI.

## Setup (one-time)

```bash
# Run from the repository root first so packages/llm-runtime dependencies are installed
bun install

cd sandbox/poc/iw4x-glitter-bots
bun install
```

## Commands

Run from `sandbox/poc/iw4x-glitter-bots`:

```bash
# Generate bots.txt, scriptdata/glitter_chat/*.txt, and scripts/mp/glitter_personalities.gsc
bun run generate:mod --out "<MW2>\mods\mp_glitter_bots"

# Optional Phase 2 live LLM chat bridge (tails games_mp.log, replies via UDP RCon)
bun run bridge --log "<MW2>\mods\mp_glitter_bots\logs\games_mp.log" --port 28961

# Optional build-time LLM phrase expander
bun run expand --person aaron

# Run local unit tests
bun test
```
