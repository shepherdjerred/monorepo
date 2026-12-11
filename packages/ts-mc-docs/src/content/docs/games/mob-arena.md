---
title: Mob Arena
description: Join a team, pick a class, and face waves of monsters.
---

Mob Arena challenges you and other players to survive waves of monsters with a class kit. You can play alone or with a group.

## Join a game

1. Use `/arena list` to see the available arenas, then `/arena join <arena>` to enter a lobby.
2. Choose a class with `/arena class <class>` and use `/arena ready` when you are ready. Everyone in the lobby must be ready before the countdown starts.
3. Fight through the waves. If you die, you become a spectator while the remaining players continue. Boss waves bring rewards, and later waves grow harder.
4. Use `/arena leave` to leave. Your belongings are restored when you return.

If a [friend](/commands/friends/) is already in an arena, a plain `/arena join` takes you to that arena instead of the default one, preferring an arena that is still gathering players. `/arena join <arena>` always goes where you say.

Use `/arena spec <arena>` to watch a game already in progress, or `/arena top <arena>` to see its best runs.

When someone opens a lobby, a run starts, or a run ends, everyone online sees a `[Games]` line in chat with a button: **[Join]** for an open lobby or the next run, **[Watch]** for a run under way. Use `/toggle-games` to turn these off. The [Discord bridge](/discord/) also posts lobby openings and results.

See [classes and waves](/games/mob-arena-classes-and-waves/) for what to expect during a run.

<div><storm-media data-manifest="/media/mob-arena-wave/media.json"><figure><img alt="The first actual Mob Arena wave begins on the preserved Colosseum floor." src="/media/mob-arena-wave/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Ready up to enter the arena and face its waves with your group.</figcaption></figure></storm-media></div>

<div><storm-media data-manifest="/media/mob-arena-spectator/media.json"><figure><img alt="A spectator watches an active Colosseum game from the preserved balcony." src="/media/mob-arena-spectator/original.webp" width="1280" height="720" loading="lazy" decoding="async"><figcaption>Use /arena spec colosseum to watch a game without joining the fight.</figcaption></figure></storm-media></div>
