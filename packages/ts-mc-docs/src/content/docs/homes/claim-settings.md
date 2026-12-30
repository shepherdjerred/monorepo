---
title: Claim settings
description: Set access and protection flags for a claimed chunk.
---

Stand where the problem happened and run `/claim check Frog` to see how Frog can build or use storage here. If a chest has its own lock, check the [lock](/homes/managing-locks/) too.

## Choose how much to share

| What you want                                                      | How to do it                                                                                          |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Let Frog help with one build                                       | Run `/claim trust Frog 2h` on the chunk. Use `/claim untrust Frog` to end the invitation early.       |
| Let Frog place and recover their own blocks on shared town land    | Give a visitor pass with `/town guest Frog 2h` if your town rules allow it.                           |
| Let Frog edit existing blocks across shared town land and outposts | Review `/town builder add Frog 2h` as a town leader. Check the scope before confirming.               |
| Keep a chunk for your home                                         | Use `/claim personal`. The town may require a marked lot. Use `/claim shared` to give the chunk back. |

## Check the flags

Stand in a claimed chunk and use `/claim settings` to open its menu. Owners and Stewards can click a flag to change it or open **Trusted players** to add or remove access. Use **Lock settings** to choose what auto-locks, or check the plot details if you are standing in a managed plot.

Use `/claim info` to read the settings in chat. Change one with `/claim flag <flag> <true|false>`, such as `/claim flag pvp false`. New claims allow PvP between players who have both opted in. Check friend access separately.

Use `/claim show` to see claim borders around you for 60 seconds. Green marks your camp or town's shared land, gold marks your personal chunks, and red marks other camps and towns.

![Example claim info: a camp owns the chunk, PvP is on, and the other listed flags are off.](/media/claim-info/original.webp)

This example shows the camp that owns the chunk followed by its current flags. Your camp name and settings will differ.

| Flag              | What turning it on allows                                                              |
| ----------------- | -------------------------------------------------------------------------------------- |
| `pvp`             | Players can fight each other.                                                          |
| `explosions`      | Explosions can affect the land.                                                        |
| `fire-spread`     | Fire can spread.                                                                       |
| `mob-griefing`    | Mobs can affect the land.                                                              |
| `public-build`    | Outsiders can build and open unlocked containers.                                      |
| `public-switches` | Outsiders can use doors and redstone controls.                                         |
| `public-entities` | Visitors can trade with villagers and ride vehicles. Animals stay protected.           |
| `friends`         | Enables the resident's friends on personal land or the owner's friends on shared land. |
| `private-pickup`  | Only members, trusted players and allowed friends can pick up items dropped here.      |

## Check friend access

On personal land, your friends can usually build, break existing blocks, open unlocked storage, and use controls. The same applies to the owner's friends on shared camp land. A town can keep outside builders out of personal homes.

Shared town land normally lets a member's friends place and recover their own blocks. A town can change this with its friends rule. An explicit owner-friends setting can give the owner's friends wider access. Friendship alone never gives someone the right to harm animals, set a home, or move a lock.

Use `/friend access Frog` to review what your friendship shares. Removing the friendship ends only that source of access. Check separately for a named invitation, a visitor pass, or a public flag.

## Dropped items

Anyone can pick up items dropped on a claim. To keep dropped items for your own people, turn on `private-pickup` with `/claim flag private-pickup true` or in `/claim settings`. Then only members, players you `/claim trust`, and friends with the required access can pick them up, and anyone else is told whose items they are. Someone else's death drops and NPC gifts meant for someone else stay protected on every claim, whatever the flag says. Allays, foxes and other mobs follow the same rule for whoever controls them.

## Trusted players

To grant one outsider access without opening the chunk to everyone, use `/claim trust <player>`. Remove that access with `/claim untrust <player>`. Locks still apply. See [Managing locks](/homes/managing-locks/).
