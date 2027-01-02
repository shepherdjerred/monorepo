---
title: Dashboard reference
description: Every section of the Scout web dashboard, what it contains, and which permission it requires.
sidebar:
  order: 2
---

The dashboard is served at `https://scout-for-lol.com/app/`. Signing in uses
Discord OAuth and the session is a cookie. Subscription, player, account, and
permission changes are recorded in History; see [History](#history) for what it
does and does not cover.

A beta deployment of the same dashboard runs at
`https://beta.scout-for-lol.com/app/` against separate data.

## Menu

| Group       | Entries                                                   |
| ----------- | --------------------------------------------------------- |
| **You**     | Home, Explore, Friends, Competitions, Reports, Challenges |
| **League**  | Champions, Clash                                          |
| **Servers** | Each server you share with Scout, and **Add a server**    |

A page that is not available to you is not listed. A server's page links to
**Manage server** if you can manage it, and to its Hall of Fame, Duels, and
Dares where those are on. Your accounts and Help are in the account menu, top right.

## Top level

| Route                      | Contents                                                |
| -------------------------- | ------------------------------------------------------- |
| `/app/`                    | Home, or Your servers if you share no server            |
| `/app/welcome`             | Guided onboarding wizard                                |
| `/app/installed`           | Landing page after adding Scout to a server             |
| `/app/explore`             | Persistent Explore conversations and contract authoring |
| `/app/players`             | People in the servers you share with Scout              |
| `/app/competitions`        | Competitions across your servers                        |
| `/app/reports`             | Reports across your servers                             |
| `/app/challenges`          | Global community challenge catalog                      |
| `/app/clash`               | Clash schedule and tracked-player roster                |
| `/app/servers/<server id>` | One server's page                                       |
| `/app/halls/<server id>`   | Member-facing Hall of Fame                              |
| `/app/g/<server id>/…`     | The management workspace for one server                 |

## Explore

Explore keeps private, branching conversations over Scout's recorded match
corpus.

What a question reads:

| Question                                         | Reads                                                                           | Players are named by |
| ------------------------------------------------ | ------------------------------------------------------------------------------- | -------------------- |
| About the game, champions, or players in general | Every match Scout has recorded, across all servers, including untracked players | Riot ID              |
| About "our", "the server", or "my group"         | Only the tracked players of the servers you are in: one, several, or all        | Scout name           |

Tracked players, their accounts, and teammate groups are read only for servers
you are in. With several servers, Explore uses the one you name, or asks.

## Server workspace sections

Each section requires the corresponding `read` permission; a section you cannot
read is not shown. Every member holds the Player role, so **Players**,
**Competitions**, and **Reports** are readable by anyone in the server.

| Section           | Route           | Contents                                                              |
| ----------------- | --------------- | --------------------------------------------------------------------- |
| **Manage server** | `subscriptions` | Channels and who posts in them, players, competitions, and reports    |
| **Players**       | `players`       | Tracked players, their Riot accounts, and their Discord links         |
| **Competitions**  | `competitions`  | Competitions, participants, and standings                             |
| **Reports**       | `reports`       | Saved ScoutQL reports, schedules, and run history                     |
| **Hall of Fame**  | `hall-of-fame`  | Enabled queue families, records, baseline state, and delivery channel |
| **History**       | `audit`         | Who changed what, and when                                            |
| **Access**        | `access`        | Who has Scout access, and what they hold                              |

**Manage server**'s channel pages are at
`channels/<channel id>`.

## Players

- Search by name.
- **Add a player**, on the list and on Manage server, takes one or more
  channels, a region, a Riot ID, and a name, optionally linking a Discord user
  and restricting queues up front.
- **My player** jumps to the player linked to your own Discord account.
- Add further Riot accounts to an existing player.
- Rename, merge, and delete players.
- Link and unlink a Discord user.
- Edit, transfer, and delete individual accounts.

## Manage server

- **Channels** lists each channel Scout posts to, and opens its page.
- **Add a player** starts tracking someone; **Add a channel** adds players to a
  channel.
- **Every channel at once** holds **Exclude ARAM for all**, **Set games for a
  channel**, and **Move channel**.
- **More** holds **Setup guide** and leads to what has no panel on the page:
  **Hall settings**, **Customs**, **Duels**, and **Dares**, each only where it
  is on.

A channel's page lists its **Players**. **Change** on a player offers **Edit
filters**, **Move to another channel**, **Mute** or **Unmute**, **Add channel**,
and **Remove**.

- **Add players** adds people to the channel.
- **Games posted here** sets the queue filter the whole channel shares.
- **Also posts here** lists the channel's reports and running competitions.
- **Move everything to another channel** moves every player.
- **Stop posting here** removes every player from the channel. Reports and
  competitions there keep posting.

## Competitions

- Create from a preset or from scratch: title, description, announcement
  channel, visibility, max participants, criteria, and dates.
- Manage participants for invite-only competitions.
- View standings, **Refresh standings**, edit, and cancel. Status shows as a
  badge derived from the dates.

Creating and editing are gated on `competitions:create` and
`competitions:update` before the form opens.

## Reports

- Start from a categorized preset library, or write ScoutQL with editor
  completion and inline diagnostics.
- **Live preview** re-runs the query against real data as you type, rendering
  the chart image and the underlying rows, plus rows returned and scanned.
- **Enabled only** filters the list; a **Source** column separates
  system-managed reports from user-written ones.
- Set title, description, destination channel, schedule, and timezone, with a
  **Next 3 runs** preview of the schedule.
- Run on demand, and read per-run status, duration, and row counts.
- Enable and disable without deleting.

Creating and editing are gated on `reports:create` and `reports:update`.

## Competitive progression

- **Hall of Fame** groups records by comparable queue family and silently
  baselines Scout-known eligible history before announcing future breaks.
- **Challenges** turn explicitly confirmed Explore drafts into immutable,
  deterministic progress contracts. Runs support a clean slate or retained
  history import.
- **Clash** shows the current tournament schedule and tracked-player roster.
  Current Clash games are pre-match only.

See the [competitive progression
reference](/docs/reference/competitive-progression/) for routes, records,
reducers, formats, and limits.

## History

Changes are listed as sentences, by day, newest first. **All**, **Players**,
**Channels**, **Reports**, and **Access** filter them, and the arrow on a row
shows the stored entry. It is a record of subscription, player, account, and permission changes — the actor,
the action, and the time. Includes changes made from Discord commands, not only
dashboard changes.

Competition and report mutations are not audited yet: creating, editing,
cancelling, and deleting them leaves no entry here.

## Access

**People** lists those with access; **Change** edits or removes a person's.
**Give access** takes a person and what they can manage: **Players**,
**Reports**, **Competitions**, **Access**, or **Everything**. **More choices**
holds the **Dashboard viewer** and **Manager** roles and the single permissions.
See the [permission reference](/docs/reference/permissions/).

## Related

- [Discord commands](/docs/reference/discord-commands/)
- [Why Scout is web-first](/docs/explanation/web-first/)
