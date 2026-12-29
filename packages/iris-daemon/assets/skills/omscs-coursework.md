---
name: omscs-coursework
description: Use when asked about school — Georgia Tech OMSCS deadlines, grades, and projects.
version: 2.0.0
platforms: [macos]
---

# OMSCS coursework (Jerred, Georgia Tech OMSCS)

## When to Use

Any question about "my class" or "school": deadlines, grades, or project status. This refers to the current-term OMSCS course.

## Where things live

- **Current course: a git workspace in `~/git/<course#>-workspace`** (e.g. `~/git/6035-workspace`). Check here FIRST (`ls -lt ~/git`). Don't search Obsidian, Calendar, or Mail for current-course deadlines; they aren't kept there.
  - `SCHEDULE.md` — project open/due table (Pacific + Eastern), quizzes, and other dates.
  - `GRADE.md` — weights, current standing, and grade math (maintained by Jerred).
  - `data/<term>/canvas/assignments-list.json` — raw Canvas assignments (`name`, `due_at`, `unlock_at` in UTC); `data/<term>/ed/threads/*.json` — Ed posts.
  - `projects/<n>_<name>/` — per-project work when he uses the workspace. A missing folder does NOT mean "not started": he has completed and submitted projects without creating one. Ground truth for completion is the Gradescope `"Successfully submitted to <project>"` email (`mail search "Successfully submitted to" --in subject --since 30d`).
- Degree-level plan/transcript: Obsidian `Main Vault/Georgia Tech/Plan.md` and `Status.md`.

## Deadline questions — procedure

1. Read `SCHEDULE.md` and `GRADE.md`.
2. Cross-check Canvas JSON for items with `due_at` >= today (convert UTC to Pacific; `04:59:59Z` PST / `03:59:59Z` PDT = `8:59 PM PT`).
3. Scan recent Ed threads for deadline/extension/due-date changes.
4. Note which remaining projects have neither a Gradescope submission email nor a `projects/` folder yet.

## Proactive reminders (heartbeat)

Send a reminder for each graded project at four points: when it opens (`9 PM PT`, so the first tick after that), and 7, 3, and 1 days before it's due. Omit 0% quizzes.

- Compute milestones from `SCHEDULE.md` in the newest `~/git/*-workspace`. Send each once on the first in-hours tick on or after its date; group items landing on the same tick.
- Include project name, due time in Pacific time, and weight. Before commenting on progress, run `mail search "Successfully submitted to <project>" --in subject --since 30d`. A Gradescope submission email means the project is done: drop pending reminders for it and never say "not started". With no email and no folder, say "no project folder yet".
- If a milestone passed before tracking began and the deadline is still ahead, flag it once now.
- If an earlier reminder the same day already said a project "opens tonight", don't send a second ping after 9 PM.
- Ed instructor announcement emails (`notification@edstem.org`) contain only the title and link. Surface one only when its title points to a deadline, extension, submission, or Gradescope while a graded project is open; include the URL without guessing the body.
- Canvas `"Recent Canvas Notifications"` digests with `"Assignment Due Date Changed"`: run `mail read` and compare against `SCHEDULE.md`. Ping only if the date or time actually changed.

## Output preferences

- List only **graded** remaining deadlines. **Omit 0%-weight quizzes and 0-point extra credit** (including all-day calendar entries like `"<project> quiz window"`).
- Pacific time, compact table (`item | opens | due | weight`), plus a brief grade-impact note if relevant.
- Note that local files are a snapshot; Gradescope is authoritative.
