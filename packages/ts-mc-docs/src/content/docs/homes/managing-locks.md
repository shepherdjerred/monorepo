---
title: Managing locks
description: Choose who can use a lock and control automatic locking.
---

Look at your chest and run **`/lock menu`**. Select **Choose a player** to invite one person, or change the groups that can open it. For help with building, see [Sharing land](/homes/sharing-land/).

## Stop town members opening your chest

For valuables, use `/lock onlyme` and review whose access will end. **Apply** clears named grants, turns off group sharing and switches off redstone. To share again, use `/lock shared` and review your defaults. Old invitations stay cleared.

- For one lock, `/lock share off` stops automatic town or camp access. `/lock friends off` stops friend access.
- For future locks, use `/lock settings town off` or `/lock settings friends off`. Existing locks stay as they are.

Use `/lock friends on` for all your [friends](/commands/friends/), including new ones. Outside personal homes, `/lock town on` shares with your current settlement and `/lock nation on` shares with your current nation. Each group stays tied to the one you chose. If you leave, the group loses that access and your next town inherits nothing.

On shared land, check **Town can move**. Depending on town settings, members who can build may also move new doors or storage. Use `/lock townmove off` to keep that lock in place. **Breaking a chest spills its contents.**

## Share a lock

Use `/lock info` to check the owner and current access. To name a helper, choose one of these invitations. Check the account shown before you apply it.

| Command                     | What Frog can do                                                             |
| --------------------------- | ---------------------------------------------------------------------------- |
| `/lock trust Frog`          | Open the lock and use its contents until you remove the invitation.          |
| `/lock trust Frog move 30m` | Open and move it for 30 minutes. Moving also needs building permission here. |
| `/lock trust Frog admin 1d` | Open it and edit access for one day. Moving it needs separate permission.    |

You can use `30m` or `1d` with any of these choices, or leave off the duration. `/lock untrust Frog` removes the named invitation. If Frog is also a friend, shares your town or has another way in, check the remaining access before you finish.

![Lock information shows the demonstration container's owner, trusted players, and access options.](/screenshots/lock-info.webp)

The message identifies the container's owner and describes its access and options. A container held by staff shows staff custody instead.

## Share several chests at once

To let Frog open your supply chests for a day, stand in the middle of the room and run **`/lock all trust Frog open 1d radius 8 chests`**. The review counts the locks within eight blocks, including those above and below you. Check the changed and skipped counts before selecting **Apply**. A double chest counts once.

You can also choose **Choose an area** during a single invitation. Pick **Chests only** or **All my locks**. Bulk changes skip other players’ locks, **Only me**, special lock types and historical holdings. Older chests in unloaded chunks can be skipped.

| What to change                                     | Command                                  |
| -------------------------------------------------- | ---------------------------------------- |
| Locks in this chunk                                | `/lock all trust Frog open here`         |
| Chests in your personal homes in this settlement   | `/lock all trust Frog open homes chests` |
| Your locks across this settlement                  | `/lock all trust Frog open town`         |
| Stop friend access to your chests here             | `/lock all friends off here chests`      |
| Let members move your town-shared equipment here   | `/lock all townmove on here`             |
| Remove Frog’s named invitation wherever it applies | `/lock all untrust Frog everywhere`      |

To change one group at a time, open `/lock all`. Choose **My friends**, **My town** or **Town can move**, then select an area. Changing a group leaves named invitations intact. A town can move equipment only on shared land and only if the lock already opens for that town.

Prefer to pick each chest? After a named invitation, use `/lock repeat`. Right-click a lock to select it, then click again to remove it. Finish with `/lock done` to review. After three matching changes, a tip offers this shortcut and `/lock area`.

In chat, use `/lock apply <review>` with the number in your message within two minutes. Use `/lock cancel` to stop. `/lock undo` previews your last saved change during this visit. Locks edited again since then are skipped.

## Copy a lock onto future placements

Look at the lock you want to copy. Use **`/cpersist`**, review its settings and apply. New locks copy its type, options and access. This also copies any named invitations still in effect, so check the original first. Run `/cpersist` again to stop copying.

## Machines and redstone

Your locked dispenser, dropper or crafter can run without an extra switch when everyone who controls it can already open it. In a home or camp, that includes friends by default. If the machine excludes those friends, it stays off. **Only me** keeps automatic redstone off too. Controls across a claim boundary must also meet these rules.

`/lock redstone on` lets the machine run even when someone else can reach its controls. Check who can reach levers, wires and sensors first. `/lock redstone off` removes that extra permission. `/lock info` shows whether the machine can run. If redstone is blocked, you get a reminder at most once every ten minutes.

Hoppers, droppers, crafters, and hopper or chest minecarts move items between your own locks and the blocks you placed without any extra setting. A minecart remembers who put it down, so your own hopper minecart loads from and unloads into your locks; one a dispenser put down belongs to nobody. Items also move between town or camp mates' locks while each lock is shared with that town or camp. When a lock stops a transfer, the owner of each container involved is told why, at most once every ten minutes for the same spot. To let items move between containers owned by different players, or into a container nobody placed, use `/lock hopper on` on each locked container involved. Use `/lock hopperin on` or `/lock hopperout on` to allow only transfers in or out, respectively.

<div><storm-media data-manifest="/media/lock-trusted/media.json"><figure><img alt="Lock information lists MapleFox with manage access" src="/media/lock-trusted/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Manage access lets a trusted player open and break the locked container.</figcaption></figure></storm-media></div>
<p><a href="/media/lock-trusted/annotated.webp" download>Download annotated image</a></p>

## Choose a lock type

The owner can change the lock by looking at it and choosing a command.

| Command                     | Access for other players                                        |
| --------------------------- | --------------------------------------------------------------- |
| `/lock private`             | Your chosen people and groups can use it.                       |
| `/lock public`              | Anyone can use it; it remains locked against takeover.          |
| `/lock donation`            | Players can put items in, but cannot take them out.             |
| `/lock supply`              | Players can take items out, but cannot put them in.             |
| `/lock display`             | Players can look, but cannot move items.                        |
| `/lock password <password>` | Players who enter the password during their session can use it. |

To open a password lock, interact with it and type the password in chat when prompted. The response is not broadcast, and access lasts until you log out.

<details><summary>Example messages for each lock type</summary>

<div><storm-media data-manifest="/media/lock-private/media.json"><figure><img alt="A private lock names its owner and blocks untrusted players." src="/media/lock-private/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>A private lock names its owner and blocks untrusted players.</figcaption></figure></storm-media></div>
<p><a href="/media/lock-private/annotated.webp" download>Download annotated image</a></p>

<div><storm-media data-manifest="/media/lock-public/media.json"><figure><img alt="A public lock allows anyone to use the container." src="/media/lock-public/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>A public lock allows anyone to use the container.</figcaption></figure></storm-media></div>
<p><a href="/media/lock-public/annotated.webp" download>Download annotated image</a></p>

<div><storm-media data-manifest="/media/lock-donation/media.json"><figure><img alt="A donation lock lets visitors add items without taking them." src="/media/lock-donation/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>A donation lock lets visitors add items without taking them.</figcaption></figure></storm-media></div>
<p><a href="/media/lock-donation/annotated.webp" download>Download annotated image</a></p>

<div><storm-media data-manifest="/media/lock-supply/media.json"><figure><img alt="A supply lock lets visitors take items without adding them." src="/media/lock-supply/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>A supply lock lets visitors take items without adding them.</figcaption></figure></storm-media></div>
<p><a href="/media/lock-supply/annotated.webp" download>Download annotated image</a></p>

<div><storm-media data-manifest="/media/lock-display/media.json"><figure><img alt="A display lock lets visitors look without moving items." src="/media/lock-display/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>A display lock lets visitors look without moving items.</figcaption></figure></storm-media></div>
<p><a href="/media/lock-display/annotated.webp" download>Download annotated image</a></p>

</details>

## Change your lock settings

`/lock settings` opens a menu of switches. Click one to turn it on or off. You can also set each one by name with `/lock settings <setting> on` or `/lock settings <setting> off`.

| Setting        | What it does                                                                 |
| -------------- | ---------------------------------------------------------------------------- |
| `autolock`     | Master switch: with it off, nothing you place locks automatically.           |
| `containers`   | Lock containers you place.                                                   |
| `doors`        | Lock doors, trapdoors, and fence gates you place.                            |
| `frames`       | Lock item frames and armor stands you place.                                 |
| `town`         | Share new locks with the current town or camp outside personal homes.        |
| `friends`      | New locks open for your friends.                                             |
| `persist`      | Copy the lock you look at (type, options, and access) onto subsequent locks. |
| `quiet`        | Hide successful lock command messages.                                       |
| `droptransfer` | Put dropped items into the container you are looking at.                     |

Everything starts on except `persist`, `quiet` and `droptransfer`. With `persist` on, a new lock copies the lock you chose. To change who counts as a friend, use [`/friend`](/commands/friends/).

The older `/lock mode <setting>` commands still work and toggle the same settings. `/lock mode nolock` is the same as turning `autolock` off.

See [Locks](/homes/locks/) for the basics and the lock limit.

## If someone cannot open a container

Start with `/lock info` to check who can open it. A building invitation alone gives no lock access. If someone can open the chest but cannot move it, check `/claim info` for building rights and check the lock for moving permission. If a hopper stops, read the message its owner received. Check that the containers belong to one owner, share the same town or have `/lock hopper` enabled.
