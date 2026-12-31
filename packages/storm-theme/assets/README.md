# Pixel art

`src/art.ts` (`@shepherdjerred/storm-theme/art`) looks these files up by name and throws on an unknown one. Sites
that serve this folder as `/storm/` get them at `/storm/<path>`.

## Ours: `icons/`

The Storm's own 16x16 drawings for skills, tracks and places. Edit
`scripts/icon-art.json`, then run the package's `generate` command; `build`
fails when a picture and its drawing differ.

## Mojang's: `items/`

These show Minecraft's art, which belongs to Mojang and Microsoft. It is not
Storm artwork and this repository grants no rights to it. The repository owner
approved committing it here.

The source textures and models match the official Minecraft: Java Edition 26.3
client file for file. The pictures are rendered from them, not copied unchanged:

- `<item>.png`: one item each, listed in `pictures.json`. Blocks are drawn as
  3D cubes or shapes, some are tinted (potions, by the color in their name), and
  `shield.png` is a simplified drawing with its own colors.
- `sheet.png`: the full item list on 32px cells, 40 to a row. `sheet.json` lists
  the item ids and their English names in cell order.

The scripts that rendered these are not in this repository, so `generate` does
not rebuild them. To add a picture for an item the sheet has, cut its cell out
of `sheet.png`: flat items go back to 16px with nearest-neighbour scaling, which
gives the same pixels, and blocks stay at 32px.
