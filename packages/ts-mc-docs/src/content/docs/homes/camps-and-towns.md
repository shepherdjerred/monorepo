---
title: Camps and towns
description: Claim a place to build, invite friends, and grow a camp into a town.
---

A camp is a free first home for you and your friends. It protects land in chunks: each chunk is 16 by 16 blocks, from the bottom to the top of the world. Use `/claim show` to see claim borders around you for a minute; they also appear for a few seconds after you claim or release a chunk, including one claimed as you build. In Java Edition, F3 and G also shows every chunk border.

## Start a camp

Stand where you want to build, run `/camp create`, and then `/claim`. A camp may also start automatically when you settle: placing a bed, or a chest and a door, can claim the chunk and set your default home if you do not have one. Placing 24 solid blocks in one chunk and staying nearby for five minutes can also start a camp. See [camp rules](/commands/camps-and-towns/#camp-rules) for the details.

For example, stand in the chunk containing your house and claim it, then move across a chunk edge and claim the neighboring chunk for a garden. Use `/claim info` in either chunk to check what you claimed.

A camp can hold up to 16 chunks in one connected shape. To add a chunk, stand in it and use `/claim`; it must share an edge with your existing land. Corners do not count. `/unclaim` releases the chunk you stand in, but cannot split the camp into separate pieces.

Building also claims land: place eight solid blocks in an unclaimed chunk that shares an edge with your camp or town, and it is claimed for you if `/claim` would have worked there. `/claim auto off` turns this off for your camp or town (owners, and a town's Stewards), and `/claim auto on` turns it back on.

The owner can invite someone with `/camp invite <player>`. The invited player joins with `/camp join <owner>`. A camp holds up to eight people, including its owner. Any member can claim land. Use `/claim personal` to reserve a chunk for yourself, or `/claim shared` to share it with the camp. If you leave, your personal chunks return to the camp.

For removing members and choosing who can use a chunk, see [Sharing a camp](/homes/sharing-a-camp/).

Check `/claim check <player>` before assuming a visitor cannot build. The owner's friends normally have building access on shared camp land. Personal chunks use the resident's friendships. New containers have their own locks. A new camp allows fights between players who have both opted in.

## Keep a camp

A camp is removed when no member comes online for long enough; its claims become wilderness, but blocks and locks remain. How long depends on how many days the camp has been active. Each calendar day (UTC) on which any member is online counts as one active day, however many times you log in that day. The day you found the camp is the first.

| Active days | Kept after the last visit |
| ----------- | ------------------------- |
| 1 or 2      | 7 days                    |
| 3 to 6      | 14 days                   |
| 7 to 13     | 30 days                   |
| 14 to 29    | 60 days                   |
| 30 or more  | 90 days                   |

Active days never go down, so a camp's protection only rises. A warning appears during the last two days. Run `/camp` to see your camp's active days and how long remains.

<div><storm-media data-manifest="/media/camp-overview/media.json"><figure><img alt="Your camp reports its members, claimed chunks, and activity window." src="/media/camp-overview/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Your camp reports its members, claimed chunks, and activity window.</figcaption></figure></storm-media></div>
<p><a href="/media/camp-overview/annotated.webp" download>Download annotated image</a></p>

## Grow into a town

Once the owner has Governor I, `/camp charter <name>` turns the camp into a named town, keeping its chunks and members. The camp's inactivity clock stops. You can train Governor with a trainer or `/perks`.

Use `/town list` to see towns and `/town info` for information about yours. A mayor or Steward can invite players with `/town invite <player>`. Invitees use `/town accept <town>` or `/town deny <town>`. Open **People and invitations** in `/town menu` to manage members or check the treasury. You can also use `/town balance`. Review the amount with `/town deposit <amount>` or `/town withdraw <amount>`, then replace the amount with `confirm` to pay. Only mayors and Stewards can withdraw.

## Manage a town

Members can leave with `/town leave`. Owners and Stewards can remove someone below their rank with `/town kick <player>`. The owner can make a member a Steward with `/town promote <player>` or return a Steward to member with `/town demote <player>`. For removal or a change in rank, repeat the command with `confirm` instead of the name. Owners cannot leave until they transfer ownership or delete the town. To transfer it, use `/town transfer <player>` and then `/town transfer confirm` within 60 seconds. The successor must be online, have Governor I, and have a high enough Governor level for the town's current land.

See [Town roles](/homes/town-roles/) for the permissions each role receives.

## Expand your town

Use `/claim show` to check borders. Run `/claim` to add your current chunk, or `/claim 1` to preview a three-by-three square. If prompted, use `/claim confirm` within 30 seconds. A town can let members expand or reserve expansion for leaders.

Keep two empty chunks next to a camp. Near a town, the minimum distance is 10 chunks, or 15 by its core. The preview shows nearby borders and the required distance. A mayor or Steward can use `/town outpost` to review a separate base and its price.

Use `/unclaim` to release a chunk when your role permits it. The owner's Governor level determines the town's limit: Governor I through V allow 50, 100, 200, 350, and 500 chunks respectively.

Use `/claim info` to inspect the chunk you stand in. [Claim settings](/homes/claim-settings/) explains how to change access and protection for each chunk.

Claims and locks work together. Sharing land does not automatically give everyone access to a locked chest. See [Locks](/homes/locks/) to choose who can open it.

## Knowing where you are

When you walk onto a camp or town's land, chat tells you whose it is, such as `Entering Ashford (town)` or `Entering Alex's camp`. Walking off says `Leaving Ashford (town) · Wilderness`, and stepping from one town straight into another says `Leaving Ashford (town) · Entering Brookfield (town)`. Moving between chunks of the same camp or town says nothing. `/claim info` shows who owns the exact chunk you stand in.

Choose where these messages appear with `/areamessages chat`, `/areamessages title`, `/areamessages actionbar`, or `/areamessages off`. Run `/areamessages` alone to see your current choice.
