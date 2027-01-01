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
(`SKY_OUT` overrides it). No server or sandbox is needed.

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

## Before committing

Structures follow the repository's normal lint, type and format rules. Split a
program into named helpers as you write it, and keep functions short. When you
only tidy code, rebuild every seed and compare the `.sky` files: they must stay
byte-identical, and moving an `rng` or `noise` call changes them.
