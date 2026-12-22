---
title: Spells
description: Bind a focus, gather reagents and cast spells.
---

Spells can help with travel, gathering and combat. Each Spellcaster level grants a few spells and gives access to the corresponding tier. Learn the remaining spells from spellbooks; you still need the matching Spellcaster level to bind and cast them.

## Discover spells

Hold right-click with a spellbook to learn its spell permanently. A book for a spell you already know is kept, so you can give it to another player. Look for them in these rewards:

- Hostile monsters occasionally drop a random spellbook when killed by a player.
- Walter's library quests reward Whirlpool for **Researching Infinite Water** and Blink for **Unshelved**.
- Skill gifts include a random spellbook at each skill's level 250 and at power level 1,000. Lower tiers are more common.
- Excavation and Fishing treasure can rarely yield a spellbook at skill level 500 and above. Lower tiers are more common.
- Seasonal events reward exclusive spellbooks: **Fear** after finding six lost jack-o'-lanterns during Stormnight, **Frostbolt** after finding ten winter presents during Winter Vigil, **Snowglobe** from the Winter Vigil Market (`/shop winter-vigil`), and **Hearthglow** from the Winter Vigil quest line.

The Spellcaster track grants these spells directly:

| Level | Spells                                |
| ----- | ------------------------------------- |
| I     | Mark, Recall, Haste                   |
| II    | Phase, Geyser, Farm                   |
| III   | Leap, Freeze, Drain Life              |
| IV    | Entomb, Ward, Storm Call              |
| V     | Thunderclap, Chain Lightning, Tempest |

## Cast a spell

Use `/spells` to open the spell menu: pick a tier tab to see that tier's spells with their reagents, cooldowns and whether you can use them, and click a spell you know to bind its focus. `/spells list` shows the same spells in chat a page at a time, and `/spells info <spell>` gives one spell's details.

To cast a spell you know, use `/spells bind <spell>` to receive its reusable focus. Hold the focus and right-click; each cast consumes the listed reagents from your inventory and starts a cooldown. For example, `/spells bind mark` binds Mark at Spellcaster I. Mark records a place, and Recall returns you to it; bind both and carry their reagents before relying on the trip. Check `/spells info mark` and `/spells info recall` for their costs and cooldowns.

<div><storm-media data-manifest="/media/spell-focus-reagents/media.json"><figure><img alt="A genuinely bound Mark focus is ready with redstone and lapis lazuli." src="/media/spell-focus-reagents/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>A bound Mark focus and ordinary redstone and lapis lazuli are ready for a cast.</figcaption></figure></storm-media></div>
<p><a href="/media/spell-focus-reagents/annotated.webp" download>Download annotated image</a></p>

<div><storm-media data-manifest="/media/spell-mark-cast/media.json"><figure><img alt="Mark records the current position and spends its required reagents." src="/media/spell-mark-cast/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Mark records this location and consumes 15 redstone and 15 lapis lazuli.</figcaption></figure></storm-media></div>
<p><a href="/media/spell-mark-cast/annotated.webp" download>Download annotated image</a></p>

<div><storm-media data-manifest="/media/spell-recall-arrival/media.json"><figure><img alt="Recall returns the player to the recorded Mark after spending the remaining redstone." src="/media/spell-recall-arrival/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Recall returns to the recorded Mark and consumes the remaining 15 redstone.</figcaption></figure></storm-media></div>
<p><a href="/media/spell-recall-arrival/annotated.webp" download>Download annotated image</a></p>

![Example spell info for Mark, showing Spellcaster I, its reagents and a one-minute cooldown.](/screenshots/spell-mark-info.webp)

The info output names the required track level, ingredients, and cooldown. Check it in game for the current values.

Single-use scrolls work differently: anyone can read one, and the scroll itself is consumed instead of focus reagents. Scrolls found as Excavation or Fishing treasure favour low tiers: a tier I spell is five times as likely as a tier V spell. Some spells share a cooldown, such as Dawn and Dusk. Bosses including the Ender Dragon, Wither, Warden and Elder Guardian are immune to spells.

Browse the [spell catalogue](/progression/spell-catalogue/) to choose a spell by tier and effect. The in-game info command shows its current reagents and cooldown.

## If a spell will not cast

Check `/spells info <spell>` for its tier, reagents and cooldown. You need the matching Spellcaster level and must have learned the spell. Hold its focus in your main hand and carry ordinary reagents; enchanted or special items cannot be spent as reagents. A shared cooldown, silence, an invalid target or protection at the destination can also prevent a cast.
