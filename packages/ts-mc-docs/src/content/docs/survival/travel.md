---
title: Travel
description: Find a place to build and travel between homes, players, and worlds.
---

Use `/rtp` to find a random wilderness location in Frontier, or `/worlds` to choose a destination. Your Travel Compass offers a biome choice for 15 free trips. Move it anywhere in your inventory, or drop it to put it away and use `/travelcompass` to get it back with the same trips. See [worlds](/survival/worlds/) for the destinations and their borders.

![An earlier travel menu offers Frontier, Skylands, and Main Map 2.](/screenshots/worlds-menu.webp)

This earlier screenshot calls Farreach "Main Map 2"; the current menu uses Farreach.

<div><storm-media data-manifest="/media/starter-compass/media.json"><figure><img alt="The Travel Compass opens the server&apos;s biome chooser." src="/media/starter-compass/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Right-click the Travel Compass to choose a biome for a wilderness trip.</figcaption></figure></storm-media></div>
<p><a href="/media/starter-compass/annotated.webp" download>Download annotated image</a></p>

At your shelter, use `/sethome` to save a home and `/home` to return. Right-clicking a bed saves a separate respawn home named `bed`; `/home` without a name goes there. Use `/home <name>` to visit a named home. Your latest bed replaces the previous bed home.

<div><storm-media data-manifest="/media/saved-homes/media.json"><figure><img alt="The saved-home list contains riverside, saved at the player&apos;s real position." src="/media/saved-homes/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Use /sethome riverside to save a location and /homes to list saved names.</figcaption></figure></storm-media></div>
<p><a href="/media/saved-homes/annotated.webp" download>Download annotated image</a></p>

Use `/spawn` to return to the windmill, `/back` to return to your previous location, or `/tpa <player>` to ask to visit another player. `/tpahere <player>` asks them to come to you; the other player must accept. Friends can also share homes (`/home share <name> on`) and skip the question for `/tpa` (`/friend settings tpa on`); see [friends commands](/commands/friends/).

Your first `/spawn` each day is free (resetting at midnight Pacific time), and teleporting out of Spawn is free. Paid trips raise the price of your next command teleport. Run `/tpinfo` or `/tpinfo home` to see your fare, cooldown, daily free `/spawn` status, and when the surcharge resets. Stargates, walking, boats, mounts and elytra are free.

Teleporting is blocked during a combat tag. See [PvP and safety](/survival/pvp/) before heading out.

## If a trip does not work

- Check `/bal` for your balance and `/tpinfo` for prices and cooldown readiness. Each travel category has its own cooldown.
- Stay still during the warmup. Moving a block or taking damage cancels the trip. You pay only for completed trips.
- Wait until your combat tag ends. Land permissions can also prevent teleporting into a destination.
- If `/home` takes you to a bed instead of your shelter, use `/homes` to see your saved homes and `/home home` for the default home.
- For a player request, make sure the other player accepts it. See [teleport requests](/survival/advanced/teleport-requests/).

For request controls, home limits, and the price table, see [travel commands in detail](/survival/advanced/travel/).
