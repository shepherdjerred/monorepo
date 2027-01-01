---
name: macos-personal-data
description: Guide for reading macOS Contacts, Calendar, Mail, Photos, and iMessage on jobs.
version: 2.0.0
platforms: [macos]
---

# macOS personal data (Contacts, Calendar, Mail, Photos, iMessage)

## When to Use

- Auditing or troubleshooting local macOS personal-data access (`AppleData.app` / TCC permissions).
- Summaries or queries over Contacts, Calendar, Mail, Photos, or iMessage history.

## Always-on rules

- **Read-only by default. Ask before ANY write** — exporting photos (even to scratch), creating/editing events, contacts, notes, or files, sending mail/messages, or toggling settings.
- Keep briefings short and concrete: counts plus actionable items (unexplained security alerts, overdue tasks, calendar conflicts).
- Never echo full phone numbers; keep handles masked (`…1234`) unless Jerred explicitly needs a raw handle.

## Use the brokered CLIs first

For messages, calendar, mail, contacts, and Facet tasks, always call the bare brokered CLIs on `PATH`: `msgs`, `mail`, `cal`, `contacts`, `facet` (plus any host-specific CLI notes in `~/.iris/skills/`). They route through Iris's host broker outside Seatbelt and read through signed `~/.iris/app/AppleData.app`. Use the JXA recipes below only for things the CLIs don't cover (such as Photos).

Money questions (net worth, balances, spending) go to `toolkit finance`, not these CLIs. Its `summary`, `accounts`, `transactions` and `cashflow` only read; Iris cannot change Finance. Never switch to another source without telling Jerred.

## Procedure & Notes

1. **Wrap every `osascript` in a timeout**: `timeout 60 osascript ...`. A hang almost always means a TCC prompt is waiting on `jobs`'s display — let Jerred click Allow via the Jobs Desktop PiP window rather than retrying blindly.
2. **Use JXA (`osascript -l JavaScript -e '...'`)** rather than AppleScript.
3. **Calendar must be running for JXA**: error `-600` -> `open -ga Calendar; sleep 5`, then retry (`-g` keeps it in the background).
4. **Viewing Photos hits without exporting**: `Application('Photos').search({for:'term'})` matches both scene labels and OCR text inside screenshots, so treat hits as candidates. Exporting counts as a write. To inspect a hit read-only, take the UUID from `m.id()` (before `/L0/001`) and view `~/Pictures/Photos Library.photoslibrary/resources/derivatives/<first char of UUID>/<UUID>_1_102_o.jpeg` (or `_1_105_c.jpeg`).
5. **Partial `.emlx` files**: a message stored as `N.partial.emlx` has headers/text but undownloaded attachments. Run `grep -aiE 'filename|Content-Type: (image|application)|X-Apple-Content-Length'` on it to see what's attached; ask before opening the message in Mail.app to download it.
6. **Medical imaging (X-ray/CT/MRI) is not in Mail**: health portals only email "New Test Result" notices; actual images and reports stay in the portal.

## Permission diagnostics (when access is denied)

1. Probe the affected CLI with a harmless read (`msgs recent -n 1`, `mail recent -n 1`, `cal list --days 1`, `contacts search Jerred`).
2. Check TCC attribution immediately after a failure:

   ```bash
   /usr/bin/log show --last 3m --style compact --info --predicate 'subsystem == "com.apple.TCC" AND (eventMessage CONTAINS "AttributionChain" OR eventMessage CONTAINS "Denied (Service Policy)")'
   ```

   Verify `AppleData.app` (`com.jerred.iris.apple-data`, located at `~/.iris/app/AppleData.app`) is both the accessing and responsible process (via `responsibility_spawnattrs_setdisclaim`) and has Full Disk Access granted.

3. Never grant Full Disk Access to `/usr/bin/python3` or an unrelated remote daemon.
4. After a reboot, FileVault keeps `jobs` offline until Jerred logs in via NanoKVM (`kvm-jobs`).

---

# Read-only fallback recipes (Photos / JXA)

## Photos: stats

```bash
timeout 60 osascript -l JavaScript -e '
const P=Application("Photos"); const it=P.mediaItems; const m=it[it.length-1];
"latest: "+m.date()+" | "+m.filename()+"\nalbums: "+P.albums.length+"\nfavorites: "+P.mediaItems.whose({favorite:true}).length'
```

## Photos: find and view a photo without exporting

```bash
timeout 60 osascript -l JavaScript -e "var P=Application('Photos'); P.search({for:'receipt'}).slice(0,20).map(function(m){return m.id()+' '+m.filename()+' '+m.date().toISOString()}).join('\n')"
```

Batch Photos queries into one `osascript` call to minimize Automation prompts.

## Photos: look up a photo by filename

```bash
timeout 60 osascript -l JavaScript -e "var P=Application('Photos'); P.mediaItems.whose({_or:[{filename:'IMG_0001.HEIC'},{filename:'IMG_0001.JPG'},{filename:'IMG_0001.jpg'}]})().map(function(m){return m.id()+' '+m.filename()+' '+m.date().toISOString()}).join('\n')"
```

`filename` matches are exact and case-sensitive; check dates since `IMG_####` numbers restart across devices.
