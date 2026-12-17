---
title: Claim settings
description: Set access and protection flags for a claimed chunk.
---

Owners and assistants can set protection and public access separately for each claimed chunk.

Stand in a claimed chunk and use `/claim settings` to open its menu. Owners and assistants can click a flag to change it or open **Trusted players** to add or remove access. Use **Lock settings** to choose what auto-locks, or check the plot details if you are standing in a managed plot.

Use `/claim info` to read the settings in chat. Change one with `/claim flag <flag> <true|false>`, such as `/claim flag pvp false`. New claims allow PvP between players who have both opted in. The other claim flags start off.

Use `/claim show` to see claim borders around you for 60 seconds. Green marks your camp or town's shared land, gold marks your personal chunks, and red marks other camps and towns.

![Example claim info: a camp owns the chunk, PvP is on, and the other listed flags are off.](/screenshots/claim-info.webp)

This example shows the camp that owns the chunk followed by its current flags. Your camp name and settings will differ.

| Flag              | What turning it on allows                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `pvp`             | Players can fight each other.                                                                  |
| `explosions`      | Explosions can affect the land.                                                                |
| `fire-spread`     | Fire can spread.                                                                               |
| `mob-griefing`    | Mobs can affect the land.                                                                      |
| `public-build`    | Outsiders can build and open unlocked containers.                                              |
| `public-switches` | Outsiders can use doors and redstone controls.                                                 |
| `public-entities` | Outsiders can use and harm protected entities, including animals.                              |
| `friends`         | Friends of the chunk's resident, or of the owner, can build, open containers and use switches. |
| `private-pickup`  | Only members, trusted players and allowed friends can pick up items dropped here.              |

Friends get the same access as a trusted player and nothing more: no teleporting to the land, no homes, and no harming animals. On a personal chunk the resident's friends count; everywhere else the owner's friends do. Open `/town settings` to see how many claims share friend access and switch it for all of them. The equivalent commands are `/claim friends on` and `/claim friends off`. Remove the friendship with `/friend` and the access ends at once.

## Dropped items

Anyone can pick up items dropped on a claim. To keep dropped items for your own people, turn on `private-pickup` with `/claim flag private-pickup true` or in `/claim settings`. Then only members, players you `/claim trust`, and friends (with `friends` on) can pick them up, and anyone else is told whose items they are. Someone else's death drops and NPC gifts meant for someone else stay protected on every claim, whatever the flag says. Allays, foxes and other mobs follow the same rule for whoever controls them.

## Trusted players

To grant one outsider access without opening the chunk to everyone, use `/claim trust <player>`. Remove that access with `/claim untrust <player>`. Locks still apply; see [Managing locks](/homes/managing-locks/).
