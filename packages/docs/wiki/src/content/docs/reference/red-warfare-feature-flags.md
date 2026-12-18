---
title: Search and Destroy feature flags reference
description: Gameplay gates, declared environment values, targeting and refresh boundaries for Search and Destroy and its bots.
---

Search and Destroy's managed flags control admission, match features, kits, rewards
and independent bot and archive services. The
[managed inventory](packages/feature-flags/src/managed-flag-inventory.json)
owns their declarations, environment overrides and targeting.

During the naming transition, gameplay and bot clients evaluate the existing
`rwf` or `rwfbots` key first and use its `snd` successor only if that key is
absent. Explicit `false` values and provider errors do not trigger a second
read. Before retiring an old key, copy its current value and targeting to its
successor using a revision-checked Flags update, verify the intended audience,
and only then remove the old key. This keeps newly provisioned defaults from
silently replacing live targeting.

## Gameplay gates

These flags live in catalog `the-storm` and project onto deployment
`minecraft/tsmc`. Every declaration defaults to `false`, without targeting
rules. Admission, kits, rewards and the seven original match features override
both `beta` and `prod` to `true`. Host settings, candidate visits, restart and bot cheats
also override both `beta` and `prod` to `true`.

| Flag                                     | Enabled behavior                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `the-storm-snd-enabled`                  | Admission through `/snd join` and the spectator commands.                                                                                                                                                                                                                                                                                                                                               |
| `the-storm-snd-match-flow-enabled`       | Map voting with seeded tie-breaks, a selected-map preview for `previewLength` with kits open, and a spawn freeze for `freezeLength`. Candidate visits extend the voting opportunity when enabled.                                                                                                                                                                                                       |
| `the-storm-snd-candidate-visits-enabled` | With match flow enabled, terrain for up to three candidates prepares serially before a 90-second voting opportunity. Members independently fly over candidates, switch maps or return. The winner's resources activate before bot arrivals and its selected-map preview.                                                                                                                                |
| `the-storm-snd-host-settings-enabled`    | The first admitted human hosts bot settings: Auto, Off or a fixed bot count, plus an Easy, Normal, Hard (the default), Expert or Master difficulty tier. Host ownership transfers to the oldest remaining human. Settings lock at vote close; later edits apply next round.                                                                                                                             |
| `the-storm-snd-restart-enabled`          | Once no living human remains in a live match, dead humans and watchers get a "Start new match" ghost hotbar item and `/snd restart`, which stops the match and queues them for the next lobby.                                                                                                                                                                                                          |
| `the-storm-snd-bot-cheats-enabled`       | With host settings on, the host's menu gains a Bot cheats submenu (and operators `/snd admin settings cheats <cheat> on\|off`) with four independent cheats for bots on teams without a human, or every bot when every team has one: superhuman reflexes, wallhacks, stat buffs and no human helpers. Active cheats show in `/snd admin status` and the `bot_cheats` property of `rwf_match_completed`. |
| `the-storm-snd-carry-over-enabled`       | Humans retain their kits and held belongings into the next lobby after a natural finish, without `/snd join`. Bots and leavers are restored. A stop releases everyone.                                                                                                                                                                                                                                  |
| `the-storm-snd-death-feed-enabled`       | Team-coloured death messages, tab-list kills, `Scored a kill assist worth n!`, `Stolen a kill!`, and the killer's remaining hearts for the victim. Assists need more than a tenth of the damage.                                                                                                                                                                                                        |
| `the-storm-snd-team-chat-enabled`        | Plain chat goes to the team (`/t`); `@` or `/g` speaks globally. `/snd teamchat` changes the remembered default. Dead players and watchers share `/dead`.                                                                                                                                                                                                                                               |
| `the-storm-snd-spectator-tools-enabled`  | The dead watch their killer for three seconds, then get a compass menu, `/snd spectate next`, `/snd spectate previous` and `/snd goto`. Ghosts and Wraiths stay hidden.                                                                                                                                                                                                                                 |
| `the-storm-snd-bomb-effects-enabled`     | Map-wide explosion audio and particles, armed-bomb hiss and smoke, and a ten-segment arming bar per team on bomb holograms.                                                                                                                                                                                                                                                                             |
| `the-storm-snd-stats-enabled`            | Stats commands, lobby leaderboards and persistent lifetime and per-kit totals.                                                                                                                                                                                                                                                                                                                          |
| `the-storm-snd-kits-enabled`             | The kit catalog, credit shop and weekly free rotation. When off, access is limited to Trooper, Longbow, Shortbow and Rewind.                                                                                                                                                                                                                                                                            |
| `the-storm-snd-killstreaks-enabled`      | Select three rewards at distinct thresholds before the round: compass at two kills, supply crate or wolves at four, iron golem at eight, napalm at eleven. Each selected reward is earned once per life; assists contribute their share.                                                                                                                                                                |

The kit gate does not widen the match's configured kit pool. Ordinary TSMC
pools are declared in
[snd.yml](packages/the-storm/server/owned/plugins/TheStorm/snd.yml).

Admission is implemented by
[FlagsSndGate](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/remote/FlagsSndGate.java).
The nine match features are declared by
[FlagsSndFeatures](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/remote/FlagsSndFeatures.java)
and applied by
[MatchRunner](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/paper/MatchRunner.java).
The kit gate and restricted access are defined by
[FlagsSndKitsGate](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/remote/FlagsSndKitsGate.java)
and [Armory](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/paper/Armory.java).
Reward thresholds come from
[Killstreak](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/domain/killstreak/Killstreak.java).

## Evaluation and cache boundaries

| Gate                | Targeting and refresh                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admission           | Player UUID with the map world as `world` context, evaluated for the admission request.                                                              |
| Nine match features | Fixed entity `the-storm-rwf-features` with the map world as `world` context, read as each lobby opens. The active match keeps its captured features. |
| Kits                | Player UUID with `world` context, evaluated when that player's armory loads. The answer remains cached until disconnect.                             |
| Killstreaks         | Player UUID with `world` context, evaluated when opening or saving reward choices and before delivering each earned reward.                          |

Successful admission starts a kit load through
[KitPicker](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/paper/KitPicker.java).
Browsing or buying through
[KitMenus](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/paper/KitMenus.java)
can also load the armory. An ordinary server login does not load it;
[PlayerListener](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/paper/PlayerListener.java)
clears the cache on quit.

[FlagsPlayerFlag](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/remote/FlagsPlayerFlag.java)
implements player targeting;
[Killstreaks](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/paper/Killstreaks.java)
checks the flag when granting a reward. The same gate controls reward selection
through the kit menu and `/snd killstreaks`.
Missing `FLAGS_URL` or `FLAGS_DEPLOYMENT` closes admission, kits and rewards,
and leaves match features off at startup, as wired by
[SndModule](packages/the-storm/plugin/modules/snd/src/main/java/com/shepherdjerred/thestorm/snd/SndModule.java).
A failed later match-feature refresh preserves the previous captured features.

## Independent controls

These declarations also default to `false`. Environment values below include
inherited defaults when no override exists; the inventory declares no targeting
for these controls.

| Flag                                      | Declared environment values                                      |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `the-storm-sndbots-chat-enabled`          | Catalog `the-storm` (`minecraft/tsmc`); beta and prod `true`.    |
| `the-storm-sndbots-learning-enabled`      | Catalog `the-storm` (`minecraft/tsmc`); beta and prod `false`.   |
| `the-storm-rwf-recording-archive-enabled` | Catalog `temporal` (`temporal/prod`); beta `false`, prod `true`. |

Bot speech also requires `chat.enabled` in `sndbots.yml`.
Bot chat uses fixed entity `the-storm-rwfbots-chat` with `world` context.
Its answer refreshes every `chat.flagRefreshSeconds`; the
[shipped configuration](packages/the-storm/server/owned/plugins/TheStorm/sndbots.yml)
enables chat and sets that interval to 30 seconds.
[FlagsChatGate](packages/the-storm/plugin/modules/sndbots/src/main/java/com/shepherdjerred/thestorm/sndbots/adapter/remote/FlagsChatGate.java)
and [SndBotsPaper](packages/the-storm/plugin/modules/sndbots/src/main/java/com/shepherdjerred/thestorm/sndbots/adapter/paper/SndBotsPaper.java)
implement the gate and refresh loop.

Learning gates accepted Trooper combat movement and attack timing separately
from ordinary authored bots. It is evaluated once at the live transition, with the match UUID as
entity and match, map and world context. It also requires an accepted model
bundle; changing the flag does not publish or install that artifact. These
contracts live in
[FlagsLearningGate](packages/the-storm/plugin/modules/sndbots/src/main/java/com/shepherdjerred/thestorm/sndbots/adapter/remote/FlagsLearningGate.java)
and [MatchLearning](packages/the-storm/plugin/modules/sndbots/src/main/java/com/shepherdjerred/thestorm/sndbots/app/learning/MatchLearning.java).

The archive copies finished recordings; its gate does not control the plugin's
recording collection. It evaluates its flag for each hourly scheduled run. Its production
targeting key is `the-storm-rwf-recording-archive-prod`, with `environment`
context. The
[archive configuration](packages/temporal/src/config/rwf-recording-archive.ts),
[schedule definition](packages/temporal/src/schedules/minecraft-schedule-definitions.ts)
and [workflow](packages/temporal/src/workflows/homelab/rwf-recording-archive.ts)
own its worker and storage contract.

## Related

- [Provision the Search and Destroy worlds](/how-to/provision-the-storm-search-and-destroy-world/)
- [Operate feature flags and check the inventory](/how-to/check-flag-inventory/)
