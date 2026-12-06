# IW4x Glitter Bots

Generates custom **Bot Warfare v2.3.0** personalities (`bots.txt`, situational
phrase banks in `scriptdata/glitter_chat/`, and `scripts/mp/glitter_personalities.gsc`)
for IW4x dedicated servers from `@shepherdjerred/glitter-context`, plus an
optional local live LLM RCon chat bridge (`gpt-6-luna`).

## Commands

```bash
# Generate bots.txt, scriptdata/glitter_chat/*.txt, and scripts/mp/glitter_personalities.gsc
bun run --cwd packages/iw4x-glitter-bots generate:mod --out "<MW2>\mods\mp_glitter_bots"

# Optional Phase 2 live LLM chat bridge (tails games_mp.log, replies via UDP RCon)
bun run --cwd packages/iw4x-glitter-bots bridge --log "<MW2>\mods\mp_glitter_bots\logs\games_mp.log" --port 28961

# Optional build-time LLM phrase expander
bun run --cwd packages/iw4x-glitter-bots expand --person aaron
```
