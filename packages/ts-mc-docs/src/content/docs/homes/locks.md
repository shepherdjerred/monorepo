---
title: Locks
description: Protect containers and share access with people you trust.
---

Place a chest and it locks for you. Look at it and run **`/lock menu`** to see who can open it. Choose **Only me** to keep valuables private. Review the names and groups that will lose access, then select **Apply**.

## Who can open my chest?

On town claims, a lock invitation lets your guest open the container. Unlocked containers follow land access, and breaking a locked container needs permission from the claim and the lock.

- **Only me** clears the invitations on that lock. Switching back to sharing keeps old invitations cleared.
- **Shared here** starts with your [friends](/commands/friends/), including friends you add later. If you belong to a town or camp, its members normally have access too. A personal home keeps that town access off.
- **Everyone** lets anyone open the chest and take items. Opening it gives no permission to break it.

**Moving a lock takes extra permission.** A friend helping on the roof can break unlocked blocks but still needs your permission to move a locked brewing stand. On shared land, your town can let members move new equipment. Look at the lock and use `/lock info` to check. A mayor cannot take over your lock just because it stands in town.

## Share one lock for half an hour

Look at your chest, run `/lock menu`, and choose **Choose a player**. Select the person, **Open only**, then **30 minutes**. Check the account name before applying. The command `/lock trust Frog open 30m` opens the same review for Frog.

When time runs out, Frog loses that invitation. Frog can still open the chest through any group you share it with. Use `/lock untrust Frog` to end the invitation early.

## What locks automatically?

Containers, doors, trapdoors, gates, item frames and armor stands lock when you place them. Use `/lock settings` to choose what locks and who can open future locks. Signs need a manual `/lock`. Use `/unlock` to remove a lock. Land rules still apply.

A double chest counts as one lock. At **1,024 locks**, new containers stay unlocked until you free up space. Your locks stay yours when you leave a town or camp. Joining a different town does not give it access to your old locks.

To share a roomful of chests, copy settings or undo a change, see [Managing locks](/homes/managing-locks/).
