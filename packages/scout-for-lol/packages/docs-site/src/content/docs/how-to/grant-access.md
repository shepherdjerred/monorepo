---
title: Grant dashboard access without Discord admin
description: Give someone exactly the Scout permissions they need, using a role preset or hand-picked scopes, and revoke it later.
sidebar:
  order: 9
---

Every member of your server is already a **Player**: without any grant, they
can see its tracked players, competitions, reports, and custom games. Only
Discord administrators and the server owner can manage Scout. Granting Scout
access adds to Player, handing out management rights **without** handing out
Discord Administrator.

You need the **Roles & access** grant permission to do this — Discord admins
have it inherently.

## Grant access

1. Open **Access** (**Give access** under **Who can change this** on the server's
   management page).
2. Under **Give access**, pick the person, or paste their user ID.
3. Under **They can manage**, choose **Players**, **Reports**, **Competitions**,
   **Access**, or **Everything**.
4. Press **Give access**.

**More choices** also offers two role presets:

- **Dashboard viewer** — read-only across the management dashboard, adding
  subscriptions and channels to what every Player sees.
- **Manager** — full day-to-day management, but cannot change who has access.

![The Access page listing a Discord admin and a person who can manage players and reports, beside the Give access panel.](../../../assets/dashboard-access.png)

**Manager** is the right default for someone helping you run the server. It
covers players, subscriptions, competitions, reports, and History, while
keeping the ability to hand out access with you.

## Grant individual permissions instead

Roles are presets, not containers — a grant is stored as one row per permission.
So you can pick scopes by hand, under **More choices**, when no preset fits.

Grant exactly what the job needs:

- Someone who only runs the weekly report → `reports: read`, `reports: run`.
- Someone who curates the roster → `players` and `accounts` actions, plus
  `subscriptions: read`.
- Someone auditing → `audit: read`.

A hand-picked set shows under the person's name as what it lets them do, rather
than as a role name. Every resource
and action is listed in the [permission
reference](/docs/reference/permissions/).

## You cannot grant what you do not have

Scout refuses to let you delegate a permission you do not hold yourself. A
Manager cannot promote anyone to Admin, and cannot grant the roles permission
they lack.

This is what stops access from quietly escalating through the people you
delegate to.

## Check who currently has access

**Access** lists everyone with a grant beyond Player, under **People**, and what
they can do. Review it when
someone changes role in the server, and when a project ends.

:::caution
**Access lists explicit Scout grants only.** Every member holds Player without
being listed. Discord administrators and the
server owner already have full access without a grant, and they are deliberately
_not_ shown on this page. Treating it as a complete list of who can change
things will miss them — check the server's Discord roles as well.

Their access comes from Discord, so removing it means changing their Discord
permissions, not their Scout grant.
:::

## Revoke access

1. Open **Access**.
2. Press **Change** beside the person.
3. Press **Remove access** and confirm, or change what they can manage and press
   **Save**.

They keep Player: every member of the server can still see its players,
competitions, reports, and custom games.

Revocation takes effect on their next request. Anything they created — players,
reports, competitions — stays.

## See what someone did

Open **History**. Grants themselves are recorded with the actor, as are the
player, account, and subscription changes someone makes with them.

Competition and report changes are not recorded yet, so History does not show
who created, edited, or cancelled those. Weigh that when handing out
`competitions` and `reports` permissions.

## Related

- [Permission reference](/docs/reference/permissions/) — every resource and
  action.
- [About Scout's access model](/docs/explanation/access-model/) — why it works
  this way.
