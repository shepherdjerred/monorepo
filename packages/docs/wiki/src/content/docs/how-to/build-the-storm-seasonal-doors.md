---
title: Author a seasonal event for The Storm
description: Define the event, prepare its sites in Spawn, and verify a player can use each activity.
---

Add the event to the owned calendar, replay its build in a disposable sandbox, and verify the event from a player's perspective. [Seasonal module guide](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/README.md#seasonal-events)

## 1. Define the event and its rewards

1. Add a unique event ID, a theme, and inclusive `firstDay` and `lastDay` values in `MM-DD` format. A December start and January end form one occurrence. Keep the event inside its theme window. [Owned seasonal calendar](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml)
2. Give every activity a unique ID within the event. Use the existing activity definitions as examples for door gifts, collectible tiers, goals, contests, and bonuses. To count quest completions toward a goal, use `metric.source: QUESTS_COMPLETED` and list the quest IDs in `metric.quests`. Each saved completion counts once, including repeatable orders. [Owned seasonal calendar](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml)
3. Add seasonal content alongside the calendar. Use `season <id>` in quest requirements, `activeWhen: season:<id>` for NPCs, and `availability: season:<id>` for shops. Set `mount: none` for a visitor on foot. List those activities in the calendar with their content IDs. [The Storm content guide](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/README.md)
4. To open a shop from a visitor's dialogue, set its option to `then: action:shops.open.<catalog-id>`. Playtest the option next to the NPC.
5. Write the in-game, Discord, and forum copy. Preview the player calendar after running `bun run --cwd packages/ts-mc-docs generate`. [Player docs contributor guide](https://github.com/shepherdjerred/monorepo/blob/main/packages/ts-mc-docs/README.md)

## 2. Check coordinates and replay the build

1. Read the integer spawn block for the configured main world. For doors, add the authored `east`, `up`, and `south` offsets to spawn X, Y, and Z. Hunt spots and NPC homes use absolute coordinates.
2. Stand at each site as a normal player. A door needs a supporting block and its configured lower half at the exact offset. Its upper half is one block up. Leave collectible spaces clear and check NPC headroom and nearby paths.
3. Capture the site into a disposable build canvas. Compile, render, and lint the build, then replay it on a fresh sandbox. For an approved live placement, take a fresh dry run and keep its plan hash and undo receipt. [Minecraft build commands](https://github.com/shepherdjerred/monorepo/blob/main/packages/mc-harness/README.md#builds)

## 3. Play through the event

1. Run `:seasonal:check` from the plugin Gradle build with the owned calendar in place. Start a disposable sandbox with a calendar copy whose dates cover the test day. [The Storm development guide](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/README.md)
2. Join as a player and check the MOTD, tab header, join banner, and `/seasonal`. Open a listed door, try an unlisted door, collect a hunt item, and confirm that progress and rewards are credited once.
3. Test the activities the event offers. For a community goal, verify the boss bar and a tier broadcast. For a shop, spend Festival Tokens and check the balance. Verify quest offers, NPC visibility, and titles where configured.
4. Run the scheduled announcement workflow in dry-run mode for three days before the start, the first day, and the final day. Use the production dates in that preview. [Temporal package guide](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/README.md)

## Related

- [Seasonal events in the player guide](https://docs.ts-mc.net/adventures/seasonal-events/)
