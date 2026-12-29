---
title: How to recover The Storm town access
description: Check a settlement migration, reconcile interrupted staff changes and resolve a disputed invitation without transferring a player's locks.
---

Verify the holder, the exact target and the current rights before changing any grant.

Use the [town access reference](/reference/the-storm-town-access/) to distinguish a resident's invitation, shared land, a lock and a group share.

## 1. Check a migration

1. Preserve a consistent pre-upgrade backup through the [server's recovery process](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/README.md). Rehearse the upgrade on an isolated copy. Keep players off the copy.
2. Check the [town store](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/java/com/shepherdjerred/thestorm/towns/adapter/db/JooqTownsStore.java) and server startup log for migration errors. Stop on any failed migration. Preserve the backup, error and database version. Never edit an applied migration.
3. Compare a sample of old towns, a camp, a resident's home and a visitor's lock before and after startup. Check membership, holder, trusted names, lock owner and enabled friend flags.
4. Check that each existing town with claims has one fixed center. Compare it with the oldest surviving claim. Verify the home and its lock remain independent.
5. Check one accepted alliance and any old pending request. Verify the accepted pair remains bilateral and no nation appeared automatically.
6. Restart the copy. Repeat the same checks before proceeding with the normal server release.

## 2. Identify the actual permission

1. Record the ticket, actor, target account and exact world and chunk. Use the lock ID for a protected block. Resolve ambiguous names to the intended account.
2. Check [town and claim details](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/towns/src/main/resources/commands/towns.yml) at the location. Compare `/claim check <player>` with `/town access` and any named invitations. Check the resident and any active suspension. Aim at the disputed block or entity and compare `/claim visitor` with `/claim visitor <player>` while the player is online.
3. Run `/accessadmin inspect <area> <owner> <other> <scope>` with the [staff command catalog](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/settings/src/main/resources/commands/settings.yml). Use `pair` for friendship, the lock ID for a lock or `world.x.z` for one claim.
4. Compare the current decision with the preview after revocation. If another source still grants access, identify it before editing anything.

:::caution[Visitor-owned chest]
Leave the chest in place. A change of mayor, a member's departure or the end of a home does not transfer ownership. Escalate a disputed lock to staff with the ticket and lock ID.
:::

## 3. Reconcile an interrupted change

1. Read `/accessadmin history <area> <owner> [case]`. Match the actor, scope and receipt. A pending record means the outcome is unknown.
2. Inspect the exact target again. Compare the live direct grant and expiry with the recorded before and after values. Do not automatically repeat a pending change.
3. For a disputed outpost charge, compare the town balance, claimed chunk and recorded purchase key. A reused slot can cost zero. Preserve discrepancies for investigation. Avoid a second purchase or manual debit.
4. For a blocked Nether selection, check the message. Move closer or reduce the radius for unloaded terrain. Choose another location for a protected route or portal. Test the actual return trip from each affected world on the isolated copy. A local clearance scan cannot verify existing portal links, safe arrival or the return route.

## 4. Correct and verify one grant

1. Use the narrowest [staff action](https://github.com/shepherdjerred/monorepo/blob/main/packages/the-storm/plugin/modules/settings/src/main/resources/commands/settings.yml) that addresses the ticket. A timed grant or extension covers one lock or one claim. Record the reason and review the predicted result.
2. Confirm the displayed receipt only if the actor, target, scope and expiry still match. Reinspect after the save.
3. For an incorrect reversible operation, the same staff member can request `/accessadmin undo <receipt> <reason>` within ten minutes. Undo requires unchanged state and the same server process.
4. After a restart or intervening change, request a fresh review. Record the final effective rights and the receipt in the ticket.

## Related

- [The Storm town access reference](/reference/the-storm-town-access/)
- [Reclaim a historical town](/how-to/reclaim-a-historical-town/)
- [Prepare and recover The Storm shops](/how-to/prepare-and-recover-the-storm-shops/)
