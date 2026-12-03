# Scythe

Standalone async-multiplayer TypeScript/web implementation of base-game **Scythe** (2–5 players, 5 factions, 5 player mats, 28 encounters, 23 objectives, 18 factory cards, 42 combat cards, 6 structure bonuses, tournament setup toggles, simultaneous turn overlap, in-turn undo, and replay).

## Local Development

```bash
# Install standalone PoC dependencies and generate Prisma client
cd sandbox/poc/scythe && bun install --no-lockfile && bun run generate

# Optional: extract official card/mat/board art from a local Steam Scythe install (outside git!)
uv run sandbox/poc/scythe/scripts/prepare-assets.py --output ~/.local/share/scythe-assets --bundle-zip ~/Sync/Sync/scythe-assets.zip

# Start local Postgres, Hono + tRPC API, and Vite client (port 7451).
# Automatically finds ~/Sync/Sync/scythe-assets.zip (unpacking into ~/.cache/scythe-assets)
# or ~/.local/share/scythe-assets; SCYTHE_ASSETS_DIR can override with any directory or .zip path.
bun run --cwd sandbox/poc/scythe dev
```

Without `SCYTHE_ASSETS_DIR`, the UI automatically falls back to procedural PixiJS and SVG tabletop graphics.
