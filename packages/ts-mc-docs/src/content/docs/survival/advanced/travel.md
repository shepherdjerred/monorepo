---
title: Travel commands in detail
description: Manage homes, requests, warps, and teleport costs.
---

Save destinations and check your price before travelling by command.

## Homes and destinations

- `/sethome <name>` saves your location; `/homes` lists homes. Use `/home <name>` to return and `/delhome <name>` to remove one.
- You can save three homes. Your latest bed saves a separate `bed` home without using a slot. `/home` without a name prefers it.
- Share a home with your friends using `/home share <name> on`, and stop with `/home share <name> off`. A friend lists your shared homes with `/homes <your name>` and travels with `/home <your name> <name>`. They pay the usual home price and cooldown. Your `bed` home is never shared. See [friends commands](/commands/friends/).
- `/warp` lists public warps; `/warp <name>` travels to one. `/spawn` returns to the windmill.
- `/back` returns to a previous teleport or death location. It remembers up to five locations.

Land permissions can prevent a teleport into a destination.

## Visit another player

Use [teleport requests](/survival/advanced/teleport-requests/) to visit another player or invite them to you.

## Prices and timing

Use `/tpinfo` or `/tpinfo <category>` for your current price, cooldown, readiness, daily free `/spawn` status, and surcharge reset time. Each category has its own cooldown, which starts on arrival.

| Command                              | Base fare | Cooldown   |
| ------------------------------------ | --------: | ---------- |
| `/spawn`                             |        10 | 30 seconds |
| `/home`, `/back`, `/tpa`, `/tpahere` |        25 | 1 minute   |
| `/warp` and world-spawn routes       |        15 | 30 seconds |
| `/rtp`                               |        25 | 1 minute   |

Your first `/spawn` each calendar day (resetting at midnight Pacific time, `America/Los_Angeles`) is free and still has its 30-second cooldown. Running `/spawn` while already in Spawn is free and does not use your daily free trip. Teleporting out of Spawn is also free and skips the warmup.

Each successful paid trip adds 10 crystals to your next fare across all commands, up to 50 extra. The surcharge resets after 20 minutes without a paid trip. For example, a second `/spawn` on the same day costs 10 crystals and raises a 25-crystal `/home` to 35 crystals.

Random teleport is free for your first seven days and still has a cooldown. Free, failed and cancelled trips cost nothing and leave the surcharge timer alone. Teleports normally have a three-second warmup. Moving a block or taking damage cancels it. Combat tags block travel. See [PvP and combat tags](/survival/advanced/combat/).

Your Travel Compass offers 15 complimentary random teleports to a biome you choose, without the command's price, warmup, or cooldown. Dropping it puts it away without spending trips; `/travelcompass` brings it back.
