---
title: Sharing land
description: Manage camp members, town roles, and access to claimed chunks.
---

Camp members and town members can share land, while personal chunks and locks keep access separate.

For a camp, see [Sharing a camp](/homes/sharing-a-camp/) to invite friends and choose personal or shared land. For a town, see [Town roles](/homes/town-roles/) to choose who can manage it.

## Give access to a chunk

Use `/claim info` on the chunk you want to share. If you manage that chunk or hold it as your home, invite a helper with `/claim trust Frog 2h`. Use `/claim untrust Frog` to remove the direct invitation. Run `/claim check Frog` to check what remains.

## Let friends build

Review what you share before becoming [friends](/commands/friends/). A resident's friends can normally build and use unlocked storage at their home. On shared camp land the owner's friends get the same access. On shared town land a member's friends normally place blocks and recover their own placements. [Claim settings](/homes/claim-settings/) can change these rules.

## Invite a visitor or builder

For a short delivery, `/town guest Frog 30m` lets Frog place and collect their own blocks on shared land. To let Frog repair an existing road, a mayor or Steward can use `/town builder add Frog 2h` and review the change with `/town access confirm`. The invitation includes shared outpost land. Personal homes stay protected.

## Share with another town

A mayor with Governor III can found a nation with `/nation create <name>`. The leading town can invite a second town with `/nation invite <town>`. The invited mayor checks `/nation` and joins with `/nation join <name>`. Review each decision with `/nation confirm` or discard it with `/nation cancel`.

Nation members can place and recover their own blocks on each other's shared claims. Personal chunks, existing builds, and storage stay protected. Leaving a nation ends its access. A direct invitation can still apply.

Land access does not override a container's lock. See [Managing locks](/homes/managing-locks/) to share an individual container.
