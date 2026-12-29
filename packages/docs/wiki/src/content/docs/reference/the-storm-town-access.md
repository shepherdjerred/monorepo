---
title: The Storm town access reference
description: Land ownership, town rules, invitations, lock access, settlement spacing and treasury charges on The Storm.
---

A town holds land, a resident can reserve a home within it, and each lock has its own owner.

The [land commands](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/resources/commands/towns.yml) expose these decisions. The [recovery guide](/how-to/recover-the-storm-town-access/) covers disputes and interrupted changes.

## Holders and groups

| Object                                                                                                                                                                                     | Scope                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Camp](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/app/TownService.java)                  | A player's first settlement. Chartering preserves its land and creates a town. One player can belong to one camp or town at a time.                                                |
| [Town](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/app/TownService.java)                  | A single treasury, claim allowance and set of members. The mayor owns the town. A Steward helps manage it. Both can release land and start outposts.                               |
| [Shared claim](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/claiming/Claiming.java) | One chunk identified by world, X and Z. An open chunk follows the town's home policy. A reserved chunk stays shared. A marked lot permits a home.                                  |
| [Personal claim](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/town/ClaimTrust.java) | One resident controls building invitations. Town ownership still counts toward the same budget. Members, including the mayor, need permission to build in another resident's home. |
| [Lock](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/lock/LockRules.java)            | Opening, moving a block, managing access and moving items through automation have separate checks. A visitor's chest remains theirs after they leave.                              |
| [Nation](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/resources/commands/towns.yml)                                               | A group of towns. A Governor III mayor can found one. Each town can join one nation by invitation. Leadership changes require acceptance.                                          |

## Authorization order

1. [ProtectionEngine](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/protection/ProtectionEngine.java) resolves the target land. Heritage, active world work, parcels and administrative regions have their own checks. PvP also requires both players' consent and both locations to allow it.
2. [TownService](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/app/TownService.java) and [ClaimTrust](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/town/ClaimTrust.java) check membership, the resident, current invitations, friendship and town agreements. A mayor's emergency suspension blocks an outsider's land access. It leaves the visitor's locks in place.
3. A resident's home excludes town-wide visitor, builder and nation rights. The outside-builder rule can block even a resident's direct invitation. Explicit friendship settings apply to the resident's friends at home and the mayor's friends on shared land.
4. [ClaimTrust](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/town/ClaimTrust.java) evaluates each action independently. A direct invitation covers its stated land. Any separate right still applies when that invitation ends. Block placement as a guest requires a tracked placement event.
5. [LockRules](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/lock/LockRules.java) checks a protected block separately. Moving it requires permission on both the land and the lock. Public opening cannot grant that right.

## Presets

Each [town preset](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/resources/commands/towns.yml) supplies seven individual answers. A mayor can change one answer without changing the rest. Changes to lock defaults apply to new shared locks.

| Question                                                            | Standard        | Build together  | Planned town |
| ------------------------------------------------------------------- | --------------- | --------------- | ------------ |
| Who can extend the border?                                          | Members         | Members         | Leaders      |
| Where can a resident make a home?                                   | Unreserved land | Unreserved land | Marked lots  |
| Can a resident invite outside home builders?                        | Yes             | Yes             | No           |
| Who can issue visitor invitations?                                  | Leaders         | Members         | Leaders      |
| Can members' friends place and recover their blocks on shared land? | Yes             | Yes             | No           |
| Can members move new shared doors?                                  | Yes             | Yes             | No           |
| Can members move new shared storage and workstations?               | No              | Yes             | No           |

Leaders are the mayor and Stewards. [Shared builders](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/town/ClaimTrust.java) may place and break existing blocks on shared land, including outposts. A leader approves this wider access.

## Action boundaries

| Action                                                                                                                                                                                                | Decision                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Guest placement](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/town/ClaimTrust.java)           | Visitors, members' friends under the town rule, and nation members can place blocks on shared land and recover their own placements. Generic build actions remain closed. A full chunk refuses new guest marks at 512 entries. |
| [One-chunk invitation](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/town/ClaimTrust.java)      | Building, breaking, placing entities, using containers and operating switches apply only there. Lock checks still apply. Named durations are 30 minutes, two hours or one day.                                                 |
| [Public market](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/protection/ProtectionEngine.java) | Public entity interaction permits trading and riding. Harming or transporting protected mobs, handling displays and opening vehicle storage use separate checks.                                                               |
| [Item pickup](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/protection/ProtectionEngine.java)   | Ordinary drops on a claim follow its pickup setting. Death drops and NPC gifts on protected land stay with the recipient. Wilderness allows ordinary pickup, including other players' death drops.                             |
| [World effects](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/world/WorldRules.java)            | Sharing a town does not join two residents' automation boundaries. Item transfers and dispensing check both endpoints. A flow can leave a claim for wilderness but cannot flow into a foreign claim.                           |
| [Nation membership](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/resources/commands/towns.yml)                                               | Access follows current membership. Joining grants no treasury, lock, personal-home or existing-block rights. Leaving also stops delivery in nation chat.                                                                       |

The [claim commands](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/resources/commands/towns.yml) distinguish two questions. `/claim check <player>` lists the sources or restrictions for placing, breaking, using unlocked storage and opening doors. `/claim visitor [player]` checks the object in view within five blocks. Without a name it checks a stranger with no memberships or grants. A named lock check can only evaluate online permission groups for a connected player. A preview cannot predict a later physics event, such as an attached block falling.

## Settlement geometry and payments

The [server configuration](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/server/owned/plugins/TheStorm/towns.yml) defines these limits. [Claiming](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/claiming/Claiming.java) evaluates all new chunks in the selected square and skips chunks the town already holds.

| Check          | Value                                                                                                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Selection      | Radius 0 through 10. Connectivity requires a shared edge. A diagonal corner alone cannot connect two claims.                                                                                                                           |
| Distance       | The larger absolute difference in X or Z, in chunks within one world. The nearest relevant pair uses newly selected land and another settlement's existing claims.                                                                     |
| Minimum        | 15 from another town's center, 10 from its other land, 3 from a camp. Exact equality passes.                                                                                                                                           |
| Warning        | Through 20 chunks inclusive. One warning covers the selection. A preview reserves no land and expires in 30 seconds.                                                                                                                   |
| Center         | First claim or middle of the first square. Existing and chartered settlements use the oldest surviving claim, then world, X and Z. The center stays fixed.                                                                             |
| Detached bases | Three paid slots per town per world. Only the founding center is free. The treasury pays 1,500, 5,000 and 10,000 crystals in order.                                                                                                    |
| Reuse          | Joining or releasing bases can free a paid slot for the same town and world. No refund. Releasing a connecting chunk cannot split a base.                                                                                              |
| Worlds         | `world`, `frontier`, `map2` and `skylands`. The shared Nether permits town outposts and connected growth. The End is excluded.                                                                                                         |
| Nether travel  | Both coordinate axes and one chunk on either side are reserved. A portal or unloaded chunk in the selection or its one-chunk perimeter blocks the operation. The perimeter stays reserved against new portals until the save finishes. |

The [storage layer](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/adapter/db/JooqTownsStore.java) records the first purchase of a slot in `towns_outpost_slot` with its purchase key, price, actor and time.
The debit, slot and claim share one database transaction. [Settling](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/app/Settling.java) publishes successful changes to the live index. Failed writes reload stored state.

## Historical boundaries

[Stored claims and settings](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/adapter/db/JooqTownsStore.java) survive migration. Missing charter answers inherit Standard. Legacy storage recorded enabled friend flags only. A missing flag cannot prove an earlier decision to switch sharing off. New explicit off settings persist.

[Existing visitor passes](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/domain/town/ClaimTrust.java) retain their earlier door and switch access. New passes are limited to placement and recovery. Accepted alliances remain bilateral. Pending alliances end without creating a nation.

The [town store](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/app/TownsStore.java) exposes a land receipt by operation UUID. A receipt identifies the actor, target, town, scope, time, expiry, revocation and previous revision. A legacy grant may predate receipts. A staff case has its own [access history](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/settings/src/main/resources/commands/settings.yml).
