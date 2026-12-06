# Scythe

Standalone async-multiplayer TypeScript/web implementation of base-game **Scythe** (2–5 players, 5 factions, 5 player mats, 28 encounters, 23 objectives, 18 factory cards, 42 combat cards, 6 structure bonuses, tournament setup toggles, simultaneous turn overlap, in-turn undo, and replay).

## Local Development

```bash
# From the repository root
bun install --frozen-lockfile
bun run --cwd sandbox/poc/scythe generate

# Optional: extract official card/mat/board art from a local Steam Scythe install (outside git!)
uv run sandbox/poc/scythe/scripts/prepare-assets.py --output ~/.local/share/scythe-assets --bundle-zip ~/Sync/Sync/scythe-assets.zip

# Start the Hono + tRPC API and Vite client (port 7451).
# Automatically finds ~/Sync/Sync/scythe-assets.zip (unpacking into ~/.cache/scythe-assets)
# or ~/.local/share/scythe-assets; SCYTHE_ASSETS_DIR can override with any directory or .zip path.
bun run --cwd sandbox/poc/scythe dev
```

Without a Steam asset bundle, the 3D board uses procedural terrain, pieces, and tabletop graphics.

Vite refreshes client changes automatically. Restart the dev server after
editing the engine or API. By default matches live in memory and disappear on
restart. Configure `DATABASE_URL` to use PostgreSQL for persistence.

The importer builds high-resolution artwork from the original Steam textures
and supplied private images. It scales small faces and icons by up to 4×, larger
paintings by up to 2×, and limits individual display textures to 4096 pixels on
the long edge. The tiled map keeps its native 14,336 × 8192 detail. The stitched
compatibility image is 8192 pixels wide. Compact boards and card thumbnails
use smaller variants. Each piece uses its original mesh with high-resolution
color and normal maps. Re-running the command checks source and output hashes.
Both mats use transparent tabletop views rendered from the same worker, mech,
structure, recruit and star models, alongside wooden cube and pawn renders.
It verifies every image and model before replacing the installed directory and ZIP.
Use `--no-upscale` with a separate output directory to extract standard artwork.

Preparation includes the native Steam triumph, popularity and power tracks,
base-game card paintings and their English encounter and objective text.
Existing packs with photographs in `tracks/` also work. Supply those with
`--track-art <directory>` using `triumph.png`, `popularity.png` and `power.png`.

For printed combat cards, save the original 2784 × 1600 four-card PNG from the
[Scythe combat resolution rules](https://rules.dized.com/game/qjEyV--bTu-DXKGZWToM1A/3alox42lSrexALzpsvefOA/combat-resolution)
as `~/.local/share/scythe-card-art/combat-faces.png`. Preparation crops all
four values with their original borders. Use `--card-art <directory>` for
another private source. English physical mat faces are optional files in
`~/.local/share/scythe-mat-art` or `--mat-art <directory>`, named
`player_<mat>.png` and `faction_<faction>.png` for all five mats and factions.
The [physical mat gallery](https://www.craiggiven.com/scythe-factions) has both
sets. Use `faction_crimea.png` for the gallery’s Crimean mat.

For the six printed structure bonus tiles, save the [Steam English rulebook](https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/414231/manuals/Scythe-Eng.pdf)
as `Scythe-Eng.pdf` in the card art directory. Preparation uses Poppler's
`pdfimages` to extract the six original faces on page 19.
