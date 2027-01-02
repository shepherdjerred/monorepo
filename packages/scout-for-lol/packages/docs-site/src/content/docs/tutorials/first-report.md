---
title: Build your first scheduled report
description: Turn on a ready-made report, run it once, and then ask Explore to change what it measures.
sidebar:
  order: 3
---

In this tutorial you will turn on a report that posts itself to a channel every
week, run it once without waiting, and change what it measures by asking in
plain language.

You need at least one tracked player who has played recently. Reports look at
recent games. When you add an account, Scout quietly imports up to its 20 most
recent games, so a new server usually has useful rows within a few minutes. An
account with no recent games still returns empty rows.

## 1. Start a new report

Go to [Manage Scout](/app/manage), choose your server, open the **Reports** tab,
and choose **New report**.

## 2. Pick a report

Choose **Who climbed**, which ranks your friends by LP gained in solo queue. The
other choices are **Best duos**, **Highlights** and, if your own account is
linked in this server, **My week**.

## 3. Choose when and where

- **When** — leave **Sundays at 9 AM**. The time is in your browser's timezone.
- **Send to** — the channel the report should post to.

## 4. Turn it on

Choose **Turn it on**. Scout opens the new report's page.

## 5. Run it once without waiting

Choose **Run now**.

Scout posts the report to the channel you picked, exactly as the schedule will.
The run is recorded in the report's history with its status, duration, and row
count, and a manual run does not disturb the schedule.

## 6. Ask for something else

The ready-made reports are a starting point. Open [Explore](/app/explore) and
ask for what you want, for example:

> Change my Who climbed report to rank everyone by games played in the last 30
> days.

Where your server has this enabled, Scout shows a confirmation card with the
change. Nothing changes until you press **Confirm**.

Scout writes the question as **ScoutQL**, its report query language. Most games
played looks like this:

```scoutql
SELECT COUNT(*) AS games, AVG(win::INT) AS win_rate
FROM match_participants
WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY
GROUP BY player
ORDER BY games DESC
LIMIT 10
RENDER leaderboard
```

You do not have to write it yourself. If you already have a query, paste it into
Explore and ask Scout to save it as a report.

## What you did

You turned on a weekly report, ran it, and changed what it measures.

From here:

- [Schedule reports and deliver them](/docs/how-to/schedule-reports/)
- [Turn a report into a chart](/docs/how-to/chart-reports/)
- [Query recipes](/docs/how-to/scoutql-recipes/) and the
  [ScoutQL reference](/docs/reference/scoutql/), for reading and writing queries.
