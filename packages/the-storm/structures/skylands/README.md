# Skylands structures

Authored buildings for the Skylands generator. Each directory is one structure;
each `.ts` in it is one **part**, a pure `mc-build` program. Different seeds of a
part are its variants. The generator reads the exported `.sky` files.

```bash
bun tool.ts build hermit-hut --seed 2 --views sheet,pov   # lint, export, render
bun tool.ts build inverted-keep/hall --views cut --floor 4
bun tool.ts view some.sky out.png --views iso-front-right
```

Exports and renders go to `~/skyproto/structures/<slug>/<part>-<seed>.*`
(`--out` overrides it). No server or sandbox is needed.

An `assembly*.ts` is a preview of the parts together over stand-in land. Building
a whole structure skips it, and `build <slug>/assembly` renders it without an
export.

The plugin reads all of them from one packed file. After changing a structure,
run these in `packages/the-storm`:

```bash
bun run structures:pack    # rewrite the packed file, and name what changed
bun run structures:check   # fail when the packed file differs from the sources
```

When two branches change the packed file, do not merge it: run `structures:pack`
again on the second one. The world's plan depends on the packed pieces, so run
`:skylands:planIsles` afterwards. Chunks that exist keep the old buildings until
`reset` in `skylands.json` goes up.

## Coordinates

`+x` right, `+y` up, `+z` is the **front**. The generator turns whole pieces in
quarter turns. `(0, 0, 0)` is the attachment point, and its meaning depends on
how the piece is mounted:

| Mount    | Origin                            | `y = 0`                               | Rule                                                                                    |
| -------- | --------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------- |
| `plot`   | centre of the footprint           | first air above flattened ground      | Foundation goes at least 3 deep. Ground outside the footprint can rise or fall a little |
| `under`  | centre of the top floor           | first cell below the land's underside | Everything is at `y <= 0`. The shaft up through the land is a separate repeating part   |
| `edge`   | a point on the coast              | first air above ground at the coast   | Land is at `z < 0`, open sky at `z > 0`. Support outboard parts with struts or chains   |
| `inside` | centre, at the surface            | first air above ground                | Goes down into solid rock. Clear every room explicitly                                  |
| `part`   | documented at the top of the file |                                       | Repeating floors and generated spans                                                    |

## Rules

- Cells you never write keep the terrain. Use `ctx.clear(box)` for rooms, doors
  and headroom inside ground or rock. `ctx.set(..., "air")` also clears.
- **No terrain in the piece.** Do not draw the island under it; the generator does.
- Every room is reachable by walking, stairs or ladders, and lit.
- Main rewards are one `vault` block per landmark or place, in the last room.
  Small finds use an ordinary `chest` or `barrel`.
- No spawners, no wardens, no shulkers, no sculk, no copied vanilla structures.
- Nothing that falls, burns or flows out on its own. Leaves are `persistent=true`.
- Blocks must survive in a vanilla world: connected, supported, correct states.

## Named spots

Events need to know where their burrows, rods and arenas are. Name such a cell
with `ctx.spot("burrow-1", x, y, z)`. The export keeps the names, and the
generator turns them with the piece. A file without names has no `spots` list.
Vaults, chests and barrels need no name.

- Name the cell of the feet, with two open cells above a floor. `stand` from
  `skyworks` names such cells and fails the build when nobody can stand there.
- Storm Spire: `start`, `strike`, `rod`, `rest`, `summit`, `cover`, `spark`.
- Root Hollow: `floor`, `burrow-1` to `burrow-6`, `pool`, `web`.
- Sunken Library: `start`, `door`; a task's centre `riddle` or `echo`, with
  `mark` and `guard`; in the last room `hall`, `reader` and `rise`.
- Inverted Keep: `start`; per floor `hall`, `guard` and `gate` (the doorway that
  stays barred); in the tip `throne` and `add`.
- Frozen Titan: `start`, `strike`, `rod`, `rest`; in the chest `heart`, `ember`
  (shelter from the cold) and `add`.
- Clockwork Observatory: `start`, `dial-1` to `dial-3`, `guard`.
- Sky Leviathan: `start` on the tail, `skull` in the head.
- The settings that use them are in `server/owned/plugins/TheStorm/landmarks/`.

## Design rules

These come from reviews of the first three structures.

- **Route:** the main route crosses every important room. A stair never serves
  two floors in a row without making the player cross the room between them.
- **No shortcut to the reward:** the last room has no opening a glider can enter.
- **Rails stop a walking player.** One horizontal chain is lower than a step, so
  it does not. Fences, walls and bars must connect to each other.
- **Rooms:** a room's job is obvious from its doorway. No two rooms in a structure
  share floor, ceiling and lighting. Each has one large focal piece, one trace of
  who was there, and deliberate empty space.
- **Outside:** the main mass differs in brightness from the land behind it at 150
  blocks. Every side has one feature and one change of depth. Save the brightest
  block for the focal point. Sky shows between separate masses seen face-on.
- **Shared mark:** every structure carries one round waxed copper porthole. In
  small finds it sits in something (a wall, gable, hull, eye socket, or the hub
  of a wheel), or it is left out. It never stands loose on a pole or an arch.
- **Supports:** nothing hangs under a top slab or an upside-down stair.
- **Ground:** grass and dirt below `y = 0` give way to the local ground, and small
  plants are dropped where they could not grow. Keep the door side open.
- **Light:** no floor or safe roof at block light 0. Use `light` blocks on roofs.

## Before committing

Structures follow the repository's normal lint, type and format rules. Split a
program into named helpers as you write it, and keep functions short. When you
only tidy code, rebuild every seed and compare the `.sky` files: they must stay
byte-identical, and moving an `rng` or `noise` call changes them.

Run `bun scripts/tools/cap-ratchet.ts` from the repository root as well. It is
stricter than lint: complexity 15, nesting depth 3, and 400 lines per file.
