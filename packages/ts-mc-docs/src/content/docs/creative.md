---
title: How to build in creative
description: Enter the creative plot world, claim a cell, merge a neighbor, and rate a plot.
---

Creative is a separate plot world with its own inventory. Claim a plot to build, invite friends, or visit other players' creations.

## Enter creative

Run `/creative`, or choose Creative on the [World Gate](/progression/stargates/#world-gate) and walk through the portal. You arrive at the glowstone crossing and switch to creative mode with an empty inventory. Your survival items, experience, and effects stay stored until you leave. `/plot` remains the survival shop-rental command.

When you arrive, a Creative title and a chat line tell you how to get back, and a Leave Creative door appears in your last hotbar slot (or the first empty one).

## Leave creative

Any of these returns your survival items, experience, and effects, and puts you back where you entered:

- Run `/creative leave`.
- Run `/spawn` (or `/hub`, `/lobby`). Inside creative it leaves creative for free, with no warmup.
- Right-click the Leave Creative door.

Creative items, experience, and effects are discarded when you leave, including the door. Drop the door if you don't need it; it disappears and comes back on your next visit. It never places as a block. Other teleports, such as `/home` or `/tpa`, are refused inside creative and remind you how to leave.

Leaves do not decay there, fire does not spread, and crops, vines, and snow do not grow on their own. Place the block you want.

Shops do not work in creative. A shop sign there is only decoration, and nobody can buy or sell from it.

The playable border is a circle centered at 0, 0 with a radius of 1,500 blocks.
Recovered builds and ownership outside that circle remain saved, but cannot be visited or claimed through normal play.

## Claim a cell

Stand on an empty cell inside the world border and run `/creative claim`. When the claim is saved, you arrive at the center of that plot. You can hold two new claims. Plots already listed in the recovered catalog do not count toward that cap. Staff are exempt from the cap.

`/creative auto` claims the nearest free cell that sits fully inside the border and takes you to its center. A road, a staff-held plot, and a plot someone else owns cannot be claimed.

![A newly claimed creative plot, with the claim confirmation in chat.](/media/creative-plot-claim/original.webp)

## Name, trust, and visit

Learn about roles, merging, maintenance, and plot copies in [managing creative plots](/creative-plots/).

## Download one plot

See [save and download creative plots](/creative-plot-copies/) for downloads and your schematic library.

## Creative map

Claimed and staff-held plots have outlines on the map named creative. Click an outline to show the plot's name when one is set, and the owner's username otherwise. A plot with neither is labelled staff. Names do not stay drawn on the map. That map is on the same [LiveMap](https://livemap.ts-mc.net/) site as survival: [creative](https://livemap.ts-mc.net/#creative). Empty cells are not marked. Survival town markers stay on the survival map.

WorldEdit in this world changes the plot you are standing in. When that plot is merged, the edit may also cover the other plots in the merge and the road between them. You can change them when you own the plot, are a member, or are trusted there. A road that is not between merged plots, or an edit that leaves the merge, is refused.
