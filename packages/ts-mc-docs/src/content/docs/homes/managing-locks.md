---
title: Managing locks
description: Choose who can use a lock and control automatic locking.
---

Look at a locked block or object to inspect or change its access. Land rules still apply separately; see [Sharing land](/homes/sharing-land/).

## Stop town members opening your chest

New locks start shared with your town or camp and with your [friends](/commands/friends/). They can open the lock but never break it.

- **One lock:** look at it and use `/lock share off` for your town or camp, or `/lock friends off` for your friends.
- **Every new lock:** use `/lock settings town off` or `/lock settings friends off`. Locks you already placed do not change.

Use `/lock share on` or `/lock friends on` to share a lock again. `/lock info` shows who can open it.

## Share a lock

Use `/lock info` to inspect its owner, access, and options. `/lock trust <player>` allows use, while `/lock trust <player> manage` also allows management and breaking. `/lock untrust <player>` removes the grant. A friend's access is checked each time they use a lock, so removing a friend takes it away at once; an explicit `/lock trust` is never replaced by friendship.

![Lock information shows the demonstration container's owner, trusted players, and access options.](/screenshots/lock-info.webp)

The message identifies the container's owner and describes its access and options. A container held by staff shows staff custody instead.

Redstone works on your locked dispensers, droppers, and crafters wherever everyone who can flip a lever on the claim could open the lock anyway. That covers a claim only you use, and your camp or town's shared land while the lock is shared with your town or camp, as new locks are. It does not cover a claim with public switches or public building, a claim with players trusted who cannot open the lock, or a personal chunk of another member. Keep the controls on such a claim: power from a lever or wire anywhere else does not count, including a claim of the same town or camp whose switches are public. Triggers you build yourself still work for anyone who can reach them, as in vanilla: if you wire a trapped chest with a lock others can open, a sculk sensor, or a lectern to a machine, other players can run it through that trigger. Anywhere else, including the wilderness, other people could flip your lever and collect what the machine drops, so redstone stays off until you use `/lock redstone on`. `/lock redstone off` turns that choice off again, and `/lock info` shows whether redstone works where the machine stands. When a lock stops redstone running a machine, its owner is told which one, at most once every ten minutes. Other players can only wire a locked machine if they can open it.

Hoppers, droppers, crafters, and hopper or chest minecarts move items between your own locks and the blocks you placed without any extra setting. A minecart remembers who put it down, so your own hopper minecart loads from and unloads into your locks; one a dispenser put down belongs to nobody. Items also move between town or camp mates' locks while each lock is shared with that town or camp. When a lock stops a transfer, the owner of each container involved is told why, at most once every ten minutes for the same spot. To let items move between containers owned by different players, or into a container nobody placed, use `/lock hopper on` on each locked container involved. Use `/lock hopperin on` or `/lock hopperout on` to allow only transfers in or out, respectively.

<div><storm-media data-manifest="/media/lock-trusted/media.json"><figure><img alt="Lock information lists MapleFox with manage access" src="/media/lock-trusted/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Manage access lets a trusted player open and break the locked container.</figcaption></figure></storm-media></div>
<p><a href="/media/lock-trusted/annotated.webp" download>Download annotated image</a></p>

## Choose a lock type

The owner can change the lock by looking at it and using one of these commands:

| Command                     | Access for other players                                        |
| --------------------------- | --------------------------------------------------------------- |
| `/lock private`             | Only trusted players and any shared town can use it.            |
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

`/lock settings` opens a menu of switches; click one to turn it on or off. Each setting stays in effect until you change it. You can also set each one by name with `/lock settings <setting> on` or `/lock settings <setting> off`:

| Setting        | What it does                                                                 |
| -------------- | ---------------------------------------------------------------------------- |
| `autolock`     | Master switch: with it off, nothing you place locks automatically.           |
| `containers`   | Lock containers you place.                                                   |
| `doors`        | Lock doors, trapdoors, and fence gates you place.                            |
| `frames`       | Lock item frames and armor stands you place.                                 |
| `town`         | New locks open for your town or camp mates.                                  |
| `friends`      | New locks open for your friends.                                             |
| `persist`      | Copy the lock you look at (type, options, and access) onto subsequent locks. |
| `quiet`        | Hide successful lock command messages.                                       |
| `droptransfer` | Put dropped items into the container you are looking at.                     |

Everything starts on except `persist`, `quiet`, and `droptransfer`. The `town` and `friends` settings only choose how a new lock starts; change an existing lock with `/lock share` and `/lock friends`. With `persist` on, a new lock copies the lock you chose instead. The menu also shows how many friends you have; manage them with [`/friend`](/commands/friends/).

The older `/lock mode <setting>` commands still work and toggle the same settings. `/lock mode nolock` is the same as turning `autolock` off.

See [Locks](/homes/locks/) for the basics and the lock limit.

## If someone cannot open a container

First check `/claim info` at the container: the player needs access to the land. Then look at the container and use `/lock info`: the owner can grant access, turn town or friend sharing back on, or change the lock type. Town and camp mates can open a lock while it is shared with the town, and friends can while it is shared with friends, but being trusted on a claim does not open the locks on it. If a hopper cannot move items, read the message its owner got: every container involved must be locked by, or placed by, the same owner, unless both locks are shared with one town or have `/lock hopper` on.
