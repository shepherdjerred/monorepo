---
title: Schedule reports and deliver them
description: Put a report on a schedule, run one on demand, read its run history, and pause it without deleting it.
sidebar:
  order: 6
---

A report is a saved ScoutQL query plus a destination channel and a schedule.
Scout checks for due reports every minute and posts the ones whose time has
come.

## Put a report on a schedule

1. Open **Reports** and create or edit a report.
2. Under **When**, pick a time:
   - Every day at 9 AM
   - Sundays at 9 AM
   - Mondays at 9 AM
   - 1st of the month at 9 AM
3. Choose **Turn it on**, or **Save** for an existing report.

## Use another time or timezone

A schedule fires in **its own timezone**, not UTC and not the reader's. A new
report takes the timezone of the browser that created it, which is not
necessarily where your members are.

For any other time or timezone, ask [Explore](/app/explore), for example
"move my weekly report to Fridays at 8 PM in Europe/London". Where your server
has this enabled, Scout shows the change for you to confirm. A report that
already has its own time or timezone keeps it when you edit its name or channel.

## Run a report on demand

Open the report and choose **Run now**.

Scout executes it immediately and posts to the destination channel exactly as
the schedule would. Manual runs do not shift the schedule — the next scheduled
fire stays where it was.

Use this to sanity-check a new report rather than waiting a week to discover the
query returns nothing.

![The Reports table showing each report's schedule, enabled state, last run status, and whether it is user-created or system-managed.](../../../assets/dashboard-reports-list.png)

The list also has an **Enabled only** toggle, and a **Source** column marking
reports Scout manages itself (for example a competition's own leaderboard)
apart from the ones people wrote.

## Read the run history

Each report keeps a history of its runs, recording:

- whether the run was **scheduled** or **manual**,
- its status, when it started, and how long it took,
- how many rows it returned.

A run that succeeds with zero rows means the query is valid but nothing matched
— usually a lookback window that is too short, a queue filter that excludes
everything, or a `HAVING` floor set too high.

## Pause a report

Toggle the report to disabled instead of deleting it. It stops firing and keeps
its query, schedule, and history. Re-enable it when you want it back.

## Change where it posts

Edit the report and choose a different channel under **Send to**. Confirm Scout can post there
— reports render as image attachments, so the channel needs **Attach Files** as
well as **Send Messages**.

## Keep report volume sane

Every scheduled report is a message in someone's feed. A server with fifteen
daily reports gets muted.

- Prefer weekly over daily for anything that is not genuinely daily news.
- Set `mentions = 0` on frequent leaderboards so they stop pinging people. See
  [Link players to their Discord accounts](/docs/how-to/link-discord-users/).
- Post reports to their own channel rather than into general chat.

Scout also caps how many reports a server can have, and how many any one person
can own within it. See [Schedules and
limits](/docs/reference/schedules-and-limits/).

## Related

- [ScoutQL reference](/docs/reference/scoutql/)
- [Turn a report into a chart](/docs/how-to/chart-reports/)
