---
title: Skills
description: Earn skill experience across twenty survival skills, unlock perks and active abilities, and claim milestone gifts.
---

Skills grow as you play survival activities. The Storm has **20 skills** organized into **4 categories of 5**—Gathering, Combat, Craft & Utility, and Adventure & Arcane. Each skill starts at level 0 and climbs to level 1000; your **power level** is the sum of all 20 skills.

![Mining skill progress and the experience needed for the next level shown in chat.](/media/skill-mining/original.webp)

## Mastery tiers

As a skill levels up from 0 to 1000, it advances through seven named Mastery Tiers:

| Tier        | Level |
| ----------- | ----- |
| Novice      | 0     |
| Initiate    | 50    |
| Apprentice  | 100   |
| Journeyman  | 250   |
| Expert      | 500   |
| Master      | 750   |
| Grandmaster | 1000  |

Reaching skill and power-level milestones unlocks gifts in `/skills gifts`. Early gifts include supplies and experience bottles. Later gifts can include spell scrolls, Storm Shards for gear upgrades, and crystals. Some milestones also unlock prefixes you can equip with `/title`. [Titles](/progression/titles/)

## Passives, specializations, and active abilities

Every skill combines three kinds of progression:

- **Constant passives** unlock at levels **25**, **100**, and **400** and stay active automatically once unlocked.
- **Specializations** unlock at level **150** (Specialization I) and level **500** (Specialization II). Each tier offers three mutually exclusive perks—pick one per tier to tailor your build.
- **Active abilities** unlock at level **50** and level **250** (with a third tier at level **600** for Gathering and Combat skills). Equip one active ability per skill.

To trigger an equipped active ability, hold its matching tool or item and **Right-Click** (or **Sneak + Right-Click**, configurable in `/skills settings`) to arm it for 3 seconds, then perform the skill's action. Duration scales from 4 seconds at low levels up to 20 seconds at level 1000, while the shared per-skill cooldown drops from 180 seconds down to 90 seconds.

You can switch active abilities and specializations from the `/skills` menu or directly with `/skills loadout <skill> <ability|spec1|spec2> <id>`.

See the [skill guide](/progression/skill-guide/) for all 20 skills, how to train them, and their passives and actives.

## Views and settings

- `/skills` (alias `/mcmmo`) opens your preferred view—the interactive Chest GUI by default.
- `/skills menu` always opens the Chest GUI.
- `/skills text` prints a compact chat summary grouped by category.
- `/skills <name>` inspects a single skill's progress, tier, and active ability.
- `/skills settings` lets you switch your default view between **GUI** and **Chat**, toggle action bar XP, boss bars, sounds, and skill chat, set your active ability trigger (`Right-Click`, `Sneak + Right-Click`, or `Disabled`), and switch skills off or on.
- `/skills disable` and `/skills enable` switch your abilities, passives, and skill messages off or back on. XP and levels keep accruing while skills are off. See [Quieter notifications](/progression/skill-guide/#quieter-notifications-and-turning-skills-off).

See [progression commands](/commands/progression/) for the full command list, including leaderboards (`/skills top`) and town rankings (`/skills town`).

## XP multipliers

Several survival bonuses stack to increase the skill XP you earn:

- **Leveled mobs**: Higher-level monsters award bonus combat XP.
- **Wilderness**: Practicing skills in unclaimed wilderness grants a bonus over claimed land.
- **Track synergy**: Progressing a matching [Track](/progression/tracks/) boosts related skills—Mechanic boosts Mining, Repair, and Smelting; Spellcaster boosts Arcana and Alchemy; Shopkeeper boosts Trading, Salvage, and Fishing; Governor boosts Woodcutting, Herbalism, and Cooking.
- **Beginner's luck**: During [beginner's luck](/survival/beginners-luck/), skills below level 50 earn up to +25% XP. The bonus shrinks as beginner's luck winds down.

## Mob Arena, PvE isolation, and restrictions

Survival skills are PvE-focused and isolated from competitive PvP:

- **Mob Arena**: Combat and Acrobatics perks, active abilities, and combat XP are enabled while you are in an active Mob Arena match. Arena combat XP is earned at **25%** of the survival rate, plus modest wave-clear and victory bonuses.
- **Search and Destroy**: Sealed match worlds strictly exclude in-match skill perks and abilities; completed matches award only a small post-match Acrobatics XP trickle.
- **Anti-exploit rules**: Mature player-planted crops, harvested berry bushes and glow berries, naturally grown farm plants (such as sugar cane, cactus, bamboo, melons, and pumpkins), and trees grown from player-planted saplings all earn XP and trigger passives and active abilities. Directly placed logs, ores, excavation blocks, and farm plants, as well as bonemealed flowers and grass, do not award XP. Spawner mobs, scripted quest mobs, and non-mob entities do not grant combat XP.

## Repair and salvage

Hold a damaged tool or weapon in your main hand and its repair material in your offhand, then right-click an **iron block** to train Repair. Hold a tool, weapon, or armor piece and right-click a **gold block** to reclaim materials and train Salvage.

See [Repair and salvage](/progression/repair/) for materials, Arcane Salvage, and Storm-tiered item protection.

## Not earning XP?

Make sure you are in survival mode in a survival world, then try a natural or grown block or a naturally spawned mob. Check `/skills <name>` before and after the activity; each of the 20 skills progresses independently.
