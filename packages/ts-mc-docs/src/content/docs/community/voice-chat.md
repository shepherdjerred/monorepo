---
title: Voice chat
description: Optional proximity voice chat for Java Edition players on The Storm.
---

The Storm supports optional proximity voice chat through the **Simple Voice Chat** mod for **Minecraft: Java Edition**. You do not need the mod to join or play — vanilla Java and Bedrock players connect normally and share the same worlds.

## Installing Simple Voice Chat

Install the Simple Voice Chat client mod for your Java mod loader (Fabric, NeoForge, Forge, or Quilt):

- Download Simple Voice Chat from [Modrinth](https://modrinth.com/plugin/simple-voice-chat).
- See the [Simple Voice Chat setup guide](https://modrepo.de/minecraft/voicechat/overview) for mod loader and microphone setup instructions.

Once installed, join **`ts-mc.net`** as usual. The mod connects automatically using UDP port `24454` on `mc.ts-mc.net`. If the voice icon shows as disconnected, check that your firewall or network allows outbound UDP traffic on port `24454`.

## How it works

- **Proximity range:** Players within **48 blocks** can hear normal speech, and players within **24 blocks** can hear whispering. Volume fades with distance.
- **Live and never recorded:** Voice audio is live only. Server-side recording is disabled (`allow_recording` is off), and The Storm never records or stores voice chat.

## Controls and muting

### Mod keybinds

Default keybinds can be changed in Minecraft's **Options → Controls → Key Binds** menu:

| Key | What it does                                                                               |
| --- | ------------------------------------------------------------------------------------------ |
| `V` | Open the voice chat menu (microphone, speaker, activation mode, per-player volume, groups) |
| `G` | Open the voice groups menu to create or join a group                                       |
| `M` | Mute or unmute your microphone                                                             |
| `N` | Disable or deafen voice chat                                                               |

### Server settings and moderation

You can control who you hear from the server side in `/settings` or at [account.ts-mc.net](https://account.ts-mc.net) under **Voice chat audience**:

| Setting                 | Who you can hear                                            |
| ----------------------- | ----------------------------------------------------------- |
| `Everyone`              | Any player in proximity or your voice group (default)       |
| `Friends, town & games` | Friends, town members, and players in your current minigame |
| `Friends & games`       | Friends and players in your current minigame                |
| `Off`                   | No incoming voice chat                                      |

Using `/ignore <player>` (or `/block <player>`) also mutes that player in voice chat. See [chat and mail](/community/chat-and-mail/) for ignore commands. Staff `/mute` actions apply to voice chat as well as text chat.

## Voice groups

Voice groups work like party channels so you can talk with friends regardless of distance. Open the `V` menu to create or join a group, or use chat commands:

- `/voicechat invite <player>` — invite a player to your current group
- `/voicechat join` — accept an invite or join a group
- `/voicechat leave` — leave your current group

Groups support optional passwords and three modes:

| Mode         | How proximity audio works                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| **Normal**   | Group members hear each other anywhere and still hear nearby players; non-members cannot hear you.      |
| **Open**     | Group members hear each other anywhere, and nearby non-members can hear you and be heard by you.        |
| **Isolated** | Group members hear only each other; players outside the group cannot hear you and you cannot hear them. |

## Ground rules and reporting

All [server norms](/norms/) apply equally to voice chat. If someone is breaking the rules or making you uncomfortable, mute or `/ignore <player>` right away and report it privately to staff with `/ticket <what happened>` in game or in [Discord](/discord/).
