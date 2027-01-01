# `@shepherdjerred/storm-livemap`

First-party React + TypeScript LiveMap HUD for [The Storm](https://ts-mc.net) (`livemap.ts-mc.net`), driving BlueMap 5.31's WebGL/Three.js `BlueMapApp` (`window.bluemap`) engine.

## Architecture

- **Engine bridge**: `LiveMapEngine` reads `window.bluemap` when the server bundle dispatches `storm:livemap-engine-ready` and refreshes the map snapshot on `storm:livemap-engine-loaded`.
- **Concept C Spatial HUD**: Full-bleed WebGL canvas (`#map-container`) with a centered floating top **Storm Island** (brand/site menu, grouped world switcher, unified search, quick theme pill), contextual **Status Banner** (auto-locate, household disambiguation, live follow, free flight), **Bottom Spatial Dock** (`Players`, `Layers`, `Display`, `Locate Me`, `3D/2D/Fly`, 60fps rotating Compass Rose, zoom, spawn reset, screenshot, share permalink, fullscreen), and bottom-left tabular-nums **Coordinate HUD**.
- **Storm Theme Integration**: Uses `@shepherdjerred/storm-theme` (`--storm-*` tokens across all 13 seasonal palettes × light/dark), synced with `ts-mc.net/storm-theme/` and `storm:viewer-loaded`, with falling seasonal particles suppressed over the 3D canvas (`data-storm-effects="off"`).
- **4-Tier Find Me Cascade**:
  1. Explicit URL query (`?follow=<name>` or `?player=<name>`, e.g. from `/livemap` in-game).
  2. Remembered identity in `localStorage` (`storm-livemap-me`).
  3. Verified Minecraft name from the signed-in forum account (`storm:viewer-loaded`).
  4. Privacy-safe ephemeral IP-hash lookup (`GET https://stats.ts-mc.net/api/v1/livemap/locate-me`).

## Design preview

`?design=next` shows the redesign in `src/next`, unfinished, while the address without it shows `src/app.tsx`. `src/main.tsx` loads one of them with its own styles. In the redesign the map has its own grid cell instead of the whole window. BlueMap resizes only when the window does, so `keepMapSized` (`src/engine/map-size.ts`) announces changes to `#map-container`. Phones get their own layout, `src/next/phone.tsx`, where the map fills the screen and one search finds everything. They draw at half resolution until the visitor picks a level of detail (`src/engine/phone-detail.ts`). The engine never runs under `bun run dev`; check map alignment on a build packaged by `packages/the-storm/server/build-livemap.sh`.

## Development

```bash
# Run against upstream live BlueMap worlds (proxies /settings.json and /maps)
bun run dev

# Offline preview with deterministic mock worlds, markers, and players
# Open http://127.0.0.1:7429/?mock=1

# Focused checks
bunx turbo run build typecheck test lint --filter=@shepherdjerred/storm-livemap
```
