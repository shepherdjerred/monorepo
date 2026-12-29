# Heartbeat triage (proactive check-ins)

This is the procedure for one Iris heartbeat tick. `~/.iris/HEARTBEAT.md` lists the checks and `~/.iris/PROACTIVE_PREFERENCES.md` says what is worth a message. This file covers how to run the checks and judge the results. Heartbeat runs are strictly read-only: any write still requires Jerred's explicit OK in an interactive chat.

## 1. Gather: one bash call per tick

```bash
date; cat ~/.iris/HEARTBEAT.md ~/.iris/PROACTIVE_PREFERENCES.md | md5
echo ---NEW; msgs recent --since 45m --incoming | grep -viE ' (Iris|Hermes) |…5508'
echo ---6H; msgs recent --since 6h | grep -viE ' (Iris|Hermes) |…5508' | grep -v '@group' | head -12   # waking hours only
echo ---MAIL; mail recent --unread -n 20 | grep -viE 'amazon|reports@sjer|digests@sjer|ops@sjer'   # filter by sender, never head -N
echo ---CAL; cal list --days 2
ls ~/git/*-workspace/projects/ 2>/dev/null || true   # waking hours only; weak progress signal, confirm with Gradescope mail (omscs-coursework)
```

Copy this command from here rather than reusing older variants from chat history (`--days 1` or `head -5` hide tomorrow's plans and bury real mail behind automation bursts).

Use `--days 2` for the calendar so plans mentioned in texts for tomorrow can be checked against it without a second call. `mail read` and `msgs history` lookups are the only follow-ups, and only when a row is a real candidate.

- Hash check: read both prompt files once; re-read only when the md5 changes.
- Read `date` first. Quiet hours run outside 08:30–22:00 Pacific; in quiet hours reply `[SILENT]` unless something is urgent. `facet summary` is long and changes slowly, so skip it on quiet ticks.
- Drop Iris's own Photon iMessage channel (`…5508`), or the watcher reacts to its own pings.
- During waking hours, include the unanswered-reply sweep (`--since 6h`, widened to `--since 16h` before 13:00 PT so overnight texts due for a 4h nudge around 12:30 aren't dropped) and check `mail search "Successfully submitted to" --in subject --since 30d` for school project progress.
- Unread mail lingers for hours and reappears on every tick. Judge only rows timestamped after the previous tick (~30m back); older unread rows were already triaged. Filter noise by sender (`grep -viE 'amazon|reports@sjer|digests@sjer|ops@sjer'`) and keep `-n 20`.
- To stay silent, reply with literally `[SILENT]`, without any "nothing changed" prose.
- If Jerred leaves an offer unanswered (add an event, delete a stale one), don't repeat it on later ticks unless new information changes the answer.

## 2. Morning catch-up (first tick at or after 08:30)

- Quiet-hours items have not been surfaced yet. Widen reads: `msgs recent --since 11h --incoming` and `mail recent -n 40` (read or unread, back to 22:00).
- Send ONE grouped message: "Morning. Overnight:" followed by one line each for texts that still need a reply and pass Section 3, unexplained security alerts, and school deadline changes. Leave out statements and ordinary inbox items. If nothing qualifies, reply `[SILENT]`.
- Compute today's school milestones (`omscs-coursework.md`, "Proactive reminders").

## 3. Texts: never relay

Heartbeat messages arrive as notifications, so relaying or summarizing a text Jerred already received just doubles the notification. Surface a text only when:

- it connects to calendar, tasks, mail, a deadline, or earlier chat context (a conflict, something to prep or buy, a concrete confirmed plan missing from the calendar), or
- it's from a real person, clearly needs a reply, and has gone unanswered for 4+ waking hours (start the clock at 08:30 for overnight texts).

Before flagging anything, run `msgs history "Name" | tail -12` and skip it if a `me` reply follows it. Skip the 4h nudge for anyone he's meeting in person right now, and never re-ping a thread already surfaced unless a new ask arrived. Loose plans with no concrete time, holiday/group greetings, automated service/2FA/delivery texts, and bare greetings from unsaved numbers stay silent.

For each candidate text naming a day, run `cal list --from <day> --to <day+1>`. Flag only a real conflict or a firm agreed plan a day or more out that isn't on the calendar ("want me to add it?"). Skip calendar offers for same-day plans starting within a few hours.

## 4. Mail: read before you report

Run `mail read <id>` before messaging about anything beyond the subject line:

- **Security** (new-device sign-in, 2FA code, password reset): state exactly what happened. Passwordless email-code logins prove nothing on their own; in quiet hours hold for morning catch-up as one line and never include the code itself.
- **Sign-in bursts**: compare the alert's IP with home IP (`curl -s --max-time 10 https://api.ipify.org`). If they match, stay `[SILENT]` during quiet hours; an unknown IP/location is urgent at any hour.
- **Alerts with no IP**: check surrounding mail in the same minute for an obvious own action (signup/OAuth). Exception: a main-Gmail "new sign-in" alert in waking hours — check for a plausible local sync cause and send one hedged line with `https://myaccount.google.com/notifications`.
- **Financial security-setting changes with no IP** (passkey, 2FA, password, email, or phone changed at a bank/brokerage): send one line once with what changed, when, and the official phone number from the email itself (never from memory).
- **Never relay the inbox.** Statements, receipts, spend alerts, refunds, cold outreach, balance-only credit monitoring, homelab/ops digests (`sjer.red` reports), Canvas grade digests (unless a due date actually moved vs `SCHEDULE.md`), job-application status emails, ToS updates, vendor promos, and newsletters stay `[SILENT]`.
- **Vendor breach notices**: verify sender domain and links, summarize what leaked and whether action is needed with a phishing reminder.
- **Scheduling emails from a person**: read the whole thread, run `cal list` across the offered days, check the sender's signature before assuming a non-Pacific time zone, and summarize free slots/conflicts once.
- **Booking cancellations/reschedules**: `mail read` for venue/date, `cal search "<venue>"`, and offer to delete/move only if the stale event is still on the calendar.

## 5. Changing what heartbeats report

When Jerred changes the rules, update BOTH `~/.iris/HEARTBEAT.md` and `~/.iris/PROACTIVE_PREFERENCES.md`. Keep his concise first-person, one-line-per-check style.
