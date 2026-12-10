---
title: Camps and towns commands
description: Create and manage a camp or town.
---

| Command                                                                                     | Action                                                                                       |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `/camp`, `/camp help`, `/camp create`                                                       | Check your camp, see help, or start a camp.                                                  |
| `/camp invite <player>`, `/camp join <owner>`                                               | Invite someone or join a camp.                                                               |
| `/camp leave`, `/camp kick <player>`                                                        | Leave a camp or remove a member.                                                             |
| `/camp charter <name>`                                                                      | Charter an eligible camp as a town.                                                          |
| `/camp delete`, `/camp delete delete`                                                       | See the deletion prompt, then confirm deletion of your camp.                                 |
| `/town` (`/towns`, `/towny`), `/town info`, `/town info <name>`                             | View your town or inspect a named town. The aliases work with all `/town` subcommands below. |
| `/town create <name>` (`new`), `/town list [page]`                                          | Create a town or browse the directory.                                                       |
| `/town invite <player>` (`add`), `/town accept <town>` (`join`), `/town deny <town>`        | Manage invitations.                                                                          |
| `/town leave`, `/town kick <player>`                                                        | Leave or remove a member.                                                                    |
| `/town promote <player>`, `/town demote <player>`                                           | Change a member's role.                                                                      |
| `/town balance` (`bal`), `/town deposit <amount>` (`dep`), `/town withdraw <amount>` (`wd`) | Check or manage town funds.                                                                  |
| `/town transfer <player>`, `/town transfer confirm`                                         | Transfer ownership with confirmation.                                                        |
| `/town rename <name>`                                                                       | Rename your town.                                                                            |
| `/town delete` (`disband`), `/town delete <name>`                                           | See the deletion prompt, then confirm by typing your town's name.                            |

Creating a town or chartering a camp requires Governor I. Some actions require the right role. See [camps and towns](/homes/camps-and-towns/).

## Camp rules

`/camp help` in game shows a short summary and links here.

- A camp is named for its owner and costs nothing. Anyone can make one.
- A bed, or a chest and a door, claims the chunk at once. Placing 24 solid blocks counts after you stay five minutes in that chunk or a neighbor. An automatic camp also sets your default home if you have none.
- A camp holds up to 16 chunks in one connected shape. A new chunk must share a full edge with the camp; corners do not count, and `/unclaim` cannot split the shape.
- `/claim personal` keeps the chunk you stand in for you: other members, including the owner, cannot build, open containers, or use animals there. The owner can still unclaim it and change its flags. `/claim shared` opens it to the camp again.
- Outsiders cannot build, open containers, or harm animals. Explosions, fire spread, and mob grief stay off. Containers lock when you place them. PvP stays on.
- Up to eight people, including the owner. Any member can `/claim`; only the owner invites, kicks, and deletes. Leaving or being kicked returns your personal chunks to the camp.
- Any member being seen keeps the camp. After 90 days with nobody seen, the camp is removed and its chunks become wilderness; blocks stay and locked containers stay locked. A warning shows during the last 14 days, and you are told the next time you log in.
- At Governor I, the owner runs `/camp charter <name>`: the same chunks, members, and personal chunks become a town, and the inactivity clock stops. `/town create <name>` also needs Governor I. `/town list` shows towns, not camps.
- To undo an automatic camp, use `/unclaim`, `/delhome`, and `/camp delete delete`.
