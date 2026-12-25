---
title: Search and Destroy match details
description: Lobby, match, bot, reward and spectator details for Search and Destroy.
---

Learn more about the lobby and matches in [Search and Destroy](/search-and-destroy/).

For choosing equipment, see [kits and the shop](/games/search-and-destroy-kits/). For arming and defusing, see [bombs](/games/search-and-destroy-bombs/).

<div><storm-media data-manifest="/media/rwf-live-hud/media.json"><figure><img alt="The live Valley of Death round displays the actual Blue Team inventory and match HUD." src="/media/rwf-live-hud/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Your team and the match state appear in the live round HUD.</figcaption></figure></storm-media></div>

## The lobby

Joining takes you to the lobby, a war room in a world of its own where
everyone waits for the round to start. Nothing can hurt you there, and if you
fall out of it you are put back on the plaza.

- The **rules** and the **match board** show how to play, the map, how many
  players and bots have joined, and how long until the round starts.
- The **armory** has kit alcoves grouped into basic, mid and advanced spines.
  Each alcove shows a kit's icon, name and what it carries, with the command
  to pick it. Only kits in the current match pool can be selected.
- The armory's **rotation wall** shows the four kits that are free to play
  this week.
- Three **vote podiums** show the maps you can vote for, and the
  **leaderboards** show the top players for kills, wins and win streak.
- The **balcony** looks out over the lobby.

Your hotbar holds two lobby items. Right-click the **nether star** to open
the kit menu and click a kit to pick it; your current kit glints. Right-click
the **red dye** to leave and go back to survival. Both disappear when the
round starts.

A bar at the top of your screen says how many more players the round is
waiting for, then counts down to the start. The last five seconds and the
start appear in the middle of your screen.

Your survival inventory, XP, health and effects are saved when you enter and
restored when you leave. If the server crashes mid-round, they are restored
the next time you log in.

## The new match flow

These parts of Search and Destroy are rolling out and may not be switched on
yet:

- **Map vote.** Three maps go on the vote as the lobby opens. Vote with
  `/snd vote <map>` or by right-clicking a podium's lodestone. The vote
  closes 20 seconds before the start, and the map with the most votes wins.
- **Preview and freeze.** Before the round, everyone looks around the chosen
  map for 15 seconds, flying (you can still change kit), then teams are dealt and
  everyone is frozen at their start for 5 seconds.
- **Straight into the next round.** When a round ends, you go back to the
  lobby with your kit and play the next round without typing `/snd join`
  again. `/snd leave`, or the **red dye** you hold once you are out, takes you
  back to survival.
- **Death messages and assists.** Every death is announced in team colours,
  the tab list shows how many are alive on each team, your teammates' kits and
  everyone's kills, and if you did more than a tenth of the damage
  to someone a teammate killed, you are told your assist.
- **Team chat.** During a round your chat goes to your team; start a line
  with `@` (or use `/g`) to talk to everyone, and `/snd teamchat` flips the
  default. The dead and watchers talk among themselves.
- **Spectating.** When you die you watch your killer for a moment, then get a
  compass to pick who to follow.
- **Bombs.** Armed bombs hiss and smoke, each team's arming progress shows above
  the bomb, and the explosion is heard across the map.
- **Statistics.** `/snd stats` shows your lifetime kills, assists, wins and
  more, `/snd top <stat>` the leaders and `/snd history` your last
  matches.

## Playing with friends

Players who are [friends](/commands/friends/) and join the same lobby are put on the same team when the teams are dealt, as long as the teams can stay even. A group of friends is split only when it is too big to fit on one team. Two friends who both picked a spread kit such as Medic are still split between teams, and an operator who places a player on a team always wins.

## Poison

Rounds do not last forever. About ten minutes in, or sooner if nobody has
died for 90 seconds, the server gives a one-minute warning. Then your food is
stripped and everyone takes rising damage that cannot be blocked. Standing
within 15 blocks of your own bomb hurts more, so camping your bomb is not a
way to wait it out.

## Bots

Rounds are filled with bots, so a round can start with a single human.
Bots have persistent names, skins and play styles, so you will come to
recognise them. They are marked with a dim ✦ after their name in the tab
list and on their nametag, and `/snd who` lists which players in the round
are bots and the kit everyone has picked. They are tuned to be beatable, not
perfect.

The bots use pathfinding to find their way around the map and game-specific
rules to guide their decisions. For example, they can choose a bomb to approach, pursue an
enemy they have seen, fight with a sword or bow, and work with teammates to
arm or defend a bomb. They can remember where they saw an enemy and respond
to sightings shared by teammates. They do not use a large language model or
generative AI. Their chat uses prewritten lines chosen for what is happening,
sometimes with a player's name filled in.

Bots choose from the first four kits unless the full kit list is enabled for
at least one player in the match. In that case, they can choose any kit in the
current match pool, even one you haven't unlocked. They use their kit's items
too. A Medic heals hurt teammates, an Explosive fires RPGs and grenades, and
Demolitions and Teleporter bots set down mines and teleporters where they wait.

Bots arrive in the lobby a few at a time during the countdown, like players
do. While they wait they wander about, come over to say hello (often by
crouching at you a few times), look at the kit alcoves, hop around and try a
kit or two before settling on the one they play.

When bot chat is enabled, bots can talk. Each one has its own voice and might greet the round, brag
about a kill, complain about a death, cheer a bomb it armed or say gg at the
end. In the lobby they say hi as they walk in, chat a little while they wait
and comment on the countdown; say hi in the lobby and one of them may say hi
back. Their lines appear in chat with the same ✦ after the name, for example
`[G][● Gravel_Fox ✦]: nice try, Alice`, so you can always tell a bot from a
person. A bot calls its own team's moments (a bomb it armed or defused,
being the last one left) in team chat, so only its teammates hear them, and
`/ignore` works on bots as it does on players. Bot chat stays in the Search and Destroy world: only players in the
round and people watching it see it, never survival chat or Discord. Bots
only answer a greeting or a remark in the lobby; they do not read your
messages during the round, and each bot waits a while between lines so chat
never floods.

## In chat

When someone opens an empty lobby, a match with players starts, or a match
ends, everyone online sees a `[Games]` line in chat: the lobby, the map and
player count, or the winning team. Its button runs `/snd join`, which joins the
lobby, or during a match lets you watch and queues you for the next one. Each
kind of announcement appears at most once a minute. Use `/toggle-games` to turn
them off.

## On Discord

The server's Discord channel announces when someone opens an empty Search and
Destroy lobby, so others know to join. It also posts each result: the map, the
winning team, the players on it and how long the match lasted, or everyone
still in the match after a draw. Rounds with only bots and rounds an admin stops
are not posted.

In that channel, `/snd-stats <player>` shows a player's matches, wins, losses,
kills and deaths, and `/status` shows who is online and which games are
running.

## Rewards

Search and Destroy pays in its own currency, Search and Destroy credits (RC), not
Crystals. A win pays 10 Credits and a loss pays 4, and each kill adds 1 more,
up to 5 a round. The payout shrinks as the share of bots in the round rises,
down to 60% when you are the only player, so a win alone against bots pays
6 to 9 Credits. A round shorter than a minute pays nobody. There is no daily
cap.

You forfeit the round's reward if you kill yourself or leave the round while
it is being played, even after you have died. If you never turn your head
during the round you count as away (AFK): you earn nothing and lose 2
Credits, though never more than you hold.

`/balance` shows your Credits next to your Crystals, and `/baltop snd_credits`
lists the players with the most Credits.

## Recordings

Matches are recorded to train the bots. A recording holds positions, actions
and pseudonymous ids. It does not include what you say in chat (only that a
line was sent and how long it was), player names or IP addresses. You are told
this when you join.

## Watching

Type `/snd spectate` to watch a round without playing. Your inventory, XP,
health and effects are saved the same way as when you join, and you watch in
spectator mode from above the arena with the round's scoreboard. Use
`/snd spectate next` to follow each living player in turn. You keep watching
from one round to the next until you type `/snd leave`, which returns you to
where you were with everything you had. You cannot watch while you are in the
round, but you can join the next round's lobby straight from watching with
`/snd join`.

Staff sometimes run a round of bots only. You can watch it, but you cannot
join it.

## Commands

| Command                       | What it does                                       |
| ----------------------------- | -------------------------------------------------- |
| `/snd join`                   | Queue for the next round                           |
| `/snd leave`                  | Leave the game or stop watching, back to survival  |
| `/snd kit <name>`             | Choose your kit for the next round                 |
| `/snd kits`                   | Open the kit menu                                  |
| `/snd buy <kit>`              | Buy a kit with Search and Destroy credits          |
| `/snd rotation`               | This week's free kits and when they change         |
| `/snd credits`                | Your Search and Destroy credits                    |
| `/snd who`                    | List the players in the round and mark bots        |
| `/snd vote <map>`             | Vote for the next map                              |
| `/snd time`                   | How long until the round starts or how long in     |
| `/snd teamchat`               | Switch whether your chat goes to your team         |
| `/snd stats [player]`         | Lifetime statistics                                |
| `/suicide`                    | Die, during a round                                |
| `/snd spectate`               | Watch the round in spectator mode without playing  |
| `/snd spectate next/previous` | While watching, follow the next or previous player |
| `/snd goto <player>`          | While watching, follow that player                 |

<details>
<summary>Spectator overlook and round result</summary>

<div><storm-media data-manifest="/media/rwf-spectator-view/media.json"><figure><img alt="A genuine spectator watches Valley of Death from its authored overview point." src="/media/rwf-spectator-view/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Leave the match and use /snd spectate to watch from the spectator view.</figcaption></figure></storm-media></div>

<div><storm-media data-manifest="/media/rwf-round-result/media.json"><figure><img alt="Blue Team wins the actual round after both remaining Red Team players give up their lives." src="/media/rwf-round-result/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>The round announces its winning team when the opposing team is eliminated.</figcaption></figure></storm-media></div>

</details>

## Transparency

Like the rest of the server, the Search and Destroy code lives in
[the public repository](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm).
See [Transparency](/survival/transparency/) for what else the server shares.
