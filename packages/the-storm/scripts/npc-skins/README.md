# NPC skins

Original 64×64 skins for every NPC in `server/owned/plugins/TheStorm/npcs`, in
one style: Spawn's timber browns, cobble greys and cream, with a little of the
fountain's teal. The Storm Watch share the teal mark and a sword, and their armor
is drawn into the skin.

| File            | Holds                                                        |
| --------------- | ------------------------------------------------------------ |
| `cast/*.ts`     | One `look(...)` per NPC: face, hair and clothes, keyed by id |
| `wardrobe.ts`   | Hair, beards and garments                                    |
| `materials.ts`  | Self-shading cloth, leather, knit, mail and plate            |
| `canvas.ts`     | The skin layout: both layers, `wide` and `slim` arms         |
| `skins/*.png`   | Generated sources, original work under CC0                   |
| `manifest.json` | Pixel hash and MineSkin record for each skin                 |

## Add or change a skin

1. Edit or add the NPC's `look` in `cast/`. Its id is the NPC's id.
2. Point the NPC's `skin:` at that id.
3. Run `bun run npc-skins:generate` from `packages/the-storm`. Only new or changed
   pixels are signed. Signing uploads the PNG to MineSkin, a public service, so
   draw nothing private and nothing copied from a real player. Pass
   `--texture-cache <file>` to resume an interrupted run.
4. Commit the source, PNG, manifest and `npcs/skins.yml` together.

`bun run npc-skins:check` runs in lint and fails when any of them disagree.
`ShippedContentTest` fails when an NPC lacks its own signed skin. The server
re-dresses an NPC when its skin changes.
