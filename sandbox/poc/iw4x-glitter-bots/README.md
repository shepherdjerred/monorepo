# IW4x Glitter Bots (Sandbox)

Personal local tool that generates custom **Bot Warfare v2.3.0** personalities
(`bots.txt`, lazy per-category phrase banks in `scriptdata/glitter_chat/`, and
`scripts/mp/glitter_personalities.gsc`) for IW4x dedicated servers from
`packages/glitter-context`, plus an optional local live LLM RCon chat bridge
(`gpt-6-luna`).

Lives in `sandbox/poc/` outside the monorepo workspace and CI.

## Setup (one-time)

```bash
cd sandbox/poc/iw4x-glitter-bots
bun install
```

## Commands

```bash
# Generate bots.txt, scriptdata/glitter_chat/*.txt, and scripts/mp/glitter_personalities.gsc
bun run --cwd sandbox/poc/iw4x-glitter-bots generate:mod --out "<MW2>\mods\mp_glitter_bots"

# Optional Phase 2 live LLM chat bridge (tails games_mp.log, replies via UDP RCon)
bun run --cwd sandbox/poc/iw4x-glitter-bots bridge --log "<MW2>\mods\mp_glitter_bots\logs\games_mp.log" --port 28961

# Optional build-time LLM phrase expander
bun run --cwd sandbox/poc/iw4x-glitter-bots expand --person aaron

# Run local unit tests
bun test
```
