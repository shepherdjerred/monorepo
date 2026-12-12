---
title: Beginner's luck rules
description: Exact numbers and edge cases for early wilderness protection.
---

Beginner's luck eases your first 12 hours of active play against levelled hostile mobs. This page lists the exact rules. New players should start with [Beginner's luck](/survival/beginners-luck/).

## Allowance

- Every account gets one allowance of 12 active hours, starting on its first session.
- AFK and offline time do not count. Active minigame time does.
- `/beginnersluck` shows your phase, current damage, mob limit, skill XP bonus, and active hours left.
- You cannot turn it off or end it early.

## Phases

| Active time    | Phase      | Effect                                                                    |
| -------------- | ---------- | ------------------------------------------------------------------------- |
| 0 to 6 hours   | Calm       | Full protection.                                                          |
| 6 to 12 hours  | Easing off | Protection fades along an S-shaped curve: slow, fastest at 9 hours, slow. |
| After 12 hours | Ended      | Normal combat. The mob limit and NPC truce end.                           |

## Values during the ramp

Values for a level 50 monster. Every value changes continuously; the table samples whole hours.

| Active hours | Damage you take | Monster level | Mob limit | Skill XP bonus |
| ------------ | --------------- | ------------- | --------- | -------------- |
| 0 to 6       | 10%             | 1             | 3         | +25%           |
| 7            | 17%             | 4             | 3         | +23%           |
| 8            | 33%             | 13            | 4         | +19%           |
| 9            | 55%             | 25            | 6         | +13%           |
| 10           | 77%             | 37            | 7         | +6%            |
| 11           | 93%             | 46            | 8         | +2%            |
| 12 or more   | 100%            | 50            | None      | None           |

## Monsters

- Levelled hostile mobs within 64 blocks of you use the reduced level. Existing mobs that engage you are reduced too.
- Damage you take from hostile mobs' melee attacks, projectiles, and explosions is reduced.
- The mob limit counts levelled hostile mobs near you. Further natural spawns are refused, and extra mobs cannot target you.
- Nearby players share the lower mob levels, but not your personal damage reduction. When several protected players are nearby, the gentlest level applies.
- Lowering a level never heals the mob or increases its rewards.

## Where it applies

- Applies in Hearthland, Frontier, Farreach, Skylands, and the Nether.
- Does not apply in Creative, minigames, Mob Arena, or the End.
- Bosses, PvP, and environmental hazards keep their normal rules.

## Skill XP bonus

Skills below level 50 earn +25% XP during the calm phase. The bonus shrinks with the ramp and ends at 12 hours. See [skills](/progression/skills/#xp-multipliers) for how it stacks with other bonuses.

## Survival NPCs

For all 12 hours, you and survival NPCs cannot damage each other. This includes the Spawn cast, South Mines characters, and roaming companions. You can still talk to them, train, and take quests. The truce ends at 12 hours.

## Chat messages

| When                | Message                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------- |
| Your first session  | Beginner's luck is on: wilderness mobs are much gentler for your first 12 active hours.       |
| 6 hours             | Beginner's luck: difficulty now rises gradually until 12 active hours.                        |
| 10 hours            | About 2 active hours of beginner's luck left — mobs are nearly back to normal.                |
| 11 hours 30 minutes | Beginner's luck ends in about 30 active minutes, and survival NPCs will be able to fight you. |
| 12 hours            | Your beginner's luck has ended. Wilderness combat is now at normal difficulty.                |

See [levelled monsters](/survival/advanced/monsters/) for wilderness difficulty after protection ends.
