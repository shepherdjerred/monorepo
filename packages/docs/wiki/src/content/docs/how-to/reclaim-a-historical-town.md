---
title: Reclaim a historical town
description: Verify a returning player's reclaim ticket and make them the mayor of a town The Storm holds in historical staff custody.
---

Verify the player's evidence against the heritage catalog, then run `/town admin assign` and confirm it.

Historical towns imported from the 2015 and 2016 archives start in staff custody with no mayor. `/town info` shows them as `Mayor unassigned` and asks players who built there before 2026 to open a `/ticket`. The command surface and permission are listed in [The Storm README](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/README.md); ticket verbs are in the [agent reference](/reference/the-storm-agent/).

1. Claim the ticket with `/ticket claim <id>` and read it with `/ticket view <id>`. Note the town the player names and their current account name.

2. Run `/town info <town>`. Continue only if it shows `Mayor unassigned`. A historic site without that line has no town to assign, and an assigned town already has a mayor.

3. Find the town's site in [`heritage.yml`](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/server/owned/plugins/TheStorm/heritage.yml) by its `activeTownName`. Check the evidence in this order:

   | Evidence                                              | Decision                                            |
   | ----------------------------------------------------- | --------------------------------------------------- |
   | The player's UUID is in the site's `editors`          | Proven builder; assign                              |
   | Signs or names in the archived town name this account | Assign when they name this account, not a lookalike |
   | Only a claim, a screenshot, or a different account    | Ask for more in a ticket comment; do not assign     |

4. Make sure the player belongs to no town or camp. A player in a town must leave it or hand it over first. A camp owner deletes it with `/camp delete delete`.

5. Run `/town admin assign <town> <player>` with the name `/town info` accepts, such as `Shrute_Farms`. Tab completion lists the towns still in custody and the site's recorded editors. The player may be offline. Run it in game or from the server console: over RCON, replies that wait for an offline player's lookup or the save never arrive, so check `/town info` instead.

6. Run `/town admin confirm` within 30 seconds. The command checks every rule again, then reports `<player> is now the mayor of <town>.` An online player is told at once; an offline player sees the town with `/town` when they return.

7. Run `/town info <town>` and check that it shows one member and no reclaim line. Resolve the ticket with `/ticket resolve <id> <note>`, naming the evidence you relied on.

:::caution[Mayorship is not building rights]
Assignment gives the player the town: members, claims, rename and treasury. It does not let them edit the protected heritage footprint. Only the site's `editors` may edit its proven construction chunks, and buffers stay in staff custody.
:::

The town's land limit follows the new mayor's Governor level. It is their level when assigned, or 0 if they were offline, and updates when they next join.

## Related

- [Review AI staff decisions](/how-to/review-ai-staff-decisions/)
- [The Storm agent reference](/reference/the-storm-agent/)
