# Storm forum runtime

The Storm's XenForo integration owns repeatable forum configuration, its portal,
independently authored child styles, and Minecraft status.
Reviewed public historical discussions retain original names and dates, with new replies enabled.

## Licensed inputs and image boundary

The runtime image contains PHP, Bun, the Storm add-on, community-owned
artwork, and the authored Flexile adaptation source. It contains no XenForo
distribution, generated native style exports, or vendor add-on code.
`config/forum.json` owns product content and topology. The language-neutral
`packages/ops-model/src/forum-bundle-policy.json` owns XenForo and licensed
style versions/checksums; PHP and TypeScript validate that same policy. A private release
bundle contains a fresh licensed XenForo `upload/` tree, from the full or the
upgrade package, and the two Flexile style archives under `vendor/`; no
third-party add-ons are required for launch.

The parent styles are Flexile adaptations for XenForo 2, authored in
`themes/flexile/`. The builder combines those tracked customizations with the
installed, licensed XenForo master template. Its generated archives contain
licensed XenForo code and remain private: `vendor/flexile-storm-light.zip` and
`vendor/flexile-storm-dark.zip`. Each archive is pinned by SHA-256, adaptation
version, appearance, native export format, and exact XenForo base version.
Both archives pass preflight before installation or either parent import.
Keep the Audentio attribution in the footer when changing the adaptation.

The shared `@shepherdjerred/storm-theme` catalog owns Classic, four seasons, eight
festivals, scenery, holiday logos, decorations, and Pacific calendar windows.
The 42 selectable styles offer System, light, and dark appearances, each with
13 explicit themes and a stable Follow calendar choice. System uses native
XenForo variations; followers inherit effective seasonal values.
The native chooser saves appearance and theme through XenForo's existing member
preferences or guest cookies. Import preserves the original six IDs, members'
selections, and the active default. Legacy parents and unrelated styles are retained.

Private bundles live in the protected `storm-forum-releases` bucket. Each release
references an immutable object key and SHA-256. Init downloads and verifies the
bundle into an ephemeral application volume. It does not install or migrate the
database. Never put licensed archives in the repository, image context, CI cache,
public artifacts, or PR attachments. Licensed inputs must comply with each vendor's
production and password-protected test installation terms.

`prepare-production.ts --publish-only` writes `delivery-bundle.json` beside the
private archive. Register that descriptor with
`toolkit deploy forum publish --file <private-output>/delivery-bundle.json --machine`.
Publication stays pending until the API independently reads the exact private
bytes, verifies the outer digest and every ZIP entry, and matches the XF/version
and style checksums to the producer's immutable repository policy. Licensed
acquisition has no invented CI pipeline; later genuine CI publications retain
the original qualified artifact identity.

Before the first upgrade, `toolkit deploy forum baseline --file <descriptor> --machine`
requests a read-only original baseline with environment ID, expected generation,
qualified original image/bundle artifact IDs, request ID and reason. Inspect it
with `toolkit deploy forum inspect <intent-id>`. Independent inspection reads the
actual completed release Job, ready Pod digests and installed database version
twice. It records original provenance without accepting a deployment. The first
upgrade freezes that baseline and checks it again before candidate source
selection. Later upgrades use the actually accepted release.

The fixed `/_delivery/status` endpoint listens only on the internal observer port
8082 and requires a dedicated read-only bearer capability. Public and admin
listeners deny that path. Missing observer credentials, unknown original source
policy, unsettled maintenance or missing native provenance block adoption.
Ordinary image rollback is refused. Velero's scheduled backups of the forum
volumes are the only backup.

## Entrypoints

| Command                   | Behavior                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun src/cli.ts assemble` | Verify and unpack the private bundle; combine the system and Mail SMTP certificate authorities.                                                                                                       |
| `bun src/cli.ts release`  | Take an exclusive release lock, close requests, install pinned dependencies, configure, import styles/history, retire generated launch content, apply the authorized account merge, and rebuild jobs. |
| `bun src/cli.ts worker`   | Poll the stage's Temporal activity queue for housekeeping.                                                                                                                                            |

The separate error-import activity reports XenForo error-log entries originating
in `src/addons/Storm/Forum/` plus in-process `Throwable` boundary records for
add-on failures that external XenForo or vendor code wraps before logging. An
event has the exception type, message, and stack; a boundary record also has the
cause chain and the entrypoint. `ErrorScrubber.php` removes credentials from
messages before they reach the spool, by the policy that
[`errors-config`](../errors-config/README.md) describes. Neither path ever
reads call arguments, request state, or the user and IP fields. The importer
deduplicates matching `xf_error_log` and boundary records. The initial run
records the current high-water IDs without backfilling old entries; each later
run handles at most 10 entries.

The cursor is `/var/lib/storm-forum/errors-cursor.json` on the files volume.
It advances only after Errors accepts each event. Event IDs are deterministic,
so a retry after interruption is deduplicated. A delivery failure leaves the
cursor before the failed event. A separate Temporal activity retries and fails
with a sanitized error, triggering the existing terminal activity alert without
repeating housekeeping. Inspect Errors connectivity and volume permissions. If the cursor's
row disappears or changes, the next run scans from zero. An identical recreated
row cannot be distinguished without a database generation marker. Preserve
or restore the cursor during recovery: removing it reinitializes at the latest
ID and skips the existing backlog.

When rolling out the import activity, deploy the Forum worker before the
Temporal workflow worker so the new activity is registered before scheduling.

Release jobs are explicit and versioned. A failed migration leaves its release
lock and maintenance marker for inspection; restarting a pod never retries a
migration. Keep the owning lock and maintenance marker until same-owner recovery
independently verifies completion.
Release code rejects an incomplete installation rather than overwriting tables.
The release's install step upgrades an existing database with XenForo's own
`xf:upgrade` when the bundle is newer, and refuses a database from a newer
release. To move to a new XenForo version, set it in the bundle policy and
`packages/delivery/registrations/specialized/storm-forum/environment.json`,
rebuild and pin the styles, and test the upgrade with `--upgrade-from` (see
[Development](#development)). Then publish and register the private bundle from
the pushed commit before that commit merges: Delivery only pairs a runtime with
a qualified bundle that matches its policy.
Renovate tracks numbered XenForo releases as a reminder to prepare a licensed
bundle and migration. Its ranking scan also surfaces separately announced XenForo
security bulletins as manual-only reminders, including fixes that do not change
the version pin. Review each bulletin and prepare any licensed patch before
advancing `packages/ops-model/src/xenforo-security-review.json`'s
`reviewedThrough` to the latest reviewed publication time in UTC. This marker
acknowledges every bulletin through that time; do not advance it past an
unreviewed notice. A feed failure marks the scan partial and preserves prior
unacknowledged notices as stale across unrelated commits. The feed is a rolling window;
edited older threads and notices that disappear between scans need separate
operator review.

For an interrupted `install`, `addons`, `seed`, `history` or `accounts` step,
the operator recovery command reports the exact journal hash. It does not retry
that step. Keep dispatch paused and the original executor stopped. Inspect the
original Job, PVC and candidate before repairing native state.
An operator can copy its terminal Pod with existing Kubernetes tooling:

```bash
kubectl --context admin@torvalds -n FORUM_NAMESPACE debug ORIGINAL_POD --copy-to=MANUAL_REPAIR_POD --container=release --keep-init-containers=true --keep-labels=true --profile=restricted --share-processes=false -- php NATIVE_COMMAND
```

Use only the original image and mounted data. For reviewed content repair the
native command arguments are `/opt/storm-forum/runtime/command.php storm:seed`,
`/opt/storm-forum/runtime/command.php storm:history --migrate`, and
`/opt/storm-forum/runtime/command.php storm:accounts --stage STAGE`; inspect their native checkpoints and
pending merge first. For installation or add-on failures, diagnose the native
installer/add-on state before using XenForo's installation or add-on recovery
tools. An incomplete installation is never overwritten by `runtime/install.php`.
Do not delete a pending merge marker to make a command pass.

Wait for the exact manual Pod to terminate, retain its result, and remove that
Pod with its recorded UID before rerunning recovery. The existing foreground
recovery command accepts `--action repair --acknowledge-step STEP
--expected-journal-sha256 HASH`. Its fixed `runtime/recovery-step-verify.php`
must prove that one step complete using native installation, add-on, content or
account checkpoints. Only then does it append that checkpoint and continue;
it never reruns the acknowledged step. Failed inspection leaves the original
owner, journal and maintenance intact.

Managed nodes, groups, permissions, navigation, widgets, and styles retain stable
IDs. `storm:seed` soft-deletes only the three mapped, unreplied generated launch
threads and records their permanent retirement. It never recreates them or deletes
unrelated content. Private support is readable by its author and staff. The portal and
recent-thread widget query only public forums.

The managed classic reactions use XenForo's native reaction entities and picker:
Like, Agree, Disagree, Funny, Winner, Informative, Useful, Optimistic, Friendly,
and Creative. Like keeps native ID 1; additional types retain registry-backed IDs.
Disagree is neutral. Stock extras are disabled without deleting existing votes;
independently customized reactions remain untouched. Captured aggregate ratings
remain in the recovery corpus; they are neither displayed nor imported as votes
because the voters are not recoverable. Posts display only native reactions.
The public `/admin.php` uses XenForo authentication and required administrator
TFA; installer, source, internal data and CLI paths remain blocked by nginx.

The Stats moderation console obtains the current XenForo visitor from
`/storm-stats/viewer` and reads evidence through the fixed
`/storm-stats/overview`, `/storm-stats/player`, and `/storm-stats/evidence` routes. Each evidence request
requires the native `general.stormViewStaffStats` permission, granted to the
managed administrator and moderator groups. The forum web pod alone can reach
the Stats staff listener; the proxy sends no visitor cookies or user-supplied
upstream URL, permits GET only, and does not cache evidence. To revoke one
account, set its XenForo permission to Never; managed group grants are
reconciled on release. Evidence access requires a production forum session;
the beta forum cannot reach production Stats. The verified production owner
(`jerred`, user ID 1) is placed in the existing administrator group if needed.

`storm:history` imports the reviewed `config/history.json` corpus with native
profile-only identities keyed by forum era and original member ID, original post names and
dates, recovered avatars, formatting, and native attachments. Profiles have
empty email addresses, native NoPassword authentication, and no restored staff
privileges. Transactional checkpoints preserve IDs, edits,
and new replies. A reviewed corpus revision requires `storm:history --migrate`;
edited messages are retained and reported. Revisions cannot omit mapped posts or
discussions; use native moderation to hide or correct existing content. Reviewed
thread title, forum, and slug changes are applied before checkpointing. Imported
identity metadata (including avatar bytes) and attachment membership/metadata
are checkpointed; unsupported revisions reject before writes, including dry runs.
`scripts/enrich-history.ts` reads an
explicit archive directory without modifying it; optional `--public-archives`
recovery copies verified public images into this package.
`scripts/expand-history.ts <archive directory>` adds captured short announcements
and image-only public replies while preserving existing identity/media checkpoints
and reviewed reconstructed endings. It restores the captured Chaos, Towns/town
subforums and Community Voting destinations. Deployment's explicit migration adds
new replies without replacing native post IDs, edits or later replies. Missing
image bytes retain original source links; recovered public imagery is served locally.
`scripts/recover-captures.ts <archive directory> <repo-local recovery directory>`
adds corroborated 2016/2022 captures and historical ratings/poll summaries. Original
registry keys remain unchanged; revival keys use an era prefix. Only the explicitly
identified owner shares a profile across eras. Rating totals stay in the recovery
corpus; captured closed poll results retain their sources. The importer does not
create voters or change reputation. The
release applies its reviewed corpus with `--migrate`, including earlier first posts
while retaining previous native posts and later replies.

For already imported profiles, run
`bun packages/storm-forum/scripts/restore-avatars.ts` from the repository root
to validate `config/avatar-recovery.json` against **production**, namespace
`storm-forum`, deployment `storm-forum-web`. Existing authenticated `kubectl`
access is required. Review the dry-run identities before adding `--apply`.
The command checks pinned image hashes and original-to-native identity mappings,
holds the history lock, rejects pending account merges, and uses XenForo's avatar
service only for profiles without custom avatars or Gravatars. It preserves
import checkpoints and never runs during deployment. Provenance distinguishes
archived bytes from explicitly approved current Minecraft heads; archived
player UUIDs support renamed players. After applying, repeat the dry run to
confirm preservation, check the returned image URLs for HTTP 200, and inspect
the affected profiles in the live forum. Add verified assets and provenance to
Git; never change checkpointed historical identity metadata to fill an avatar.

To recover an archived account, register and verify a current account, then submit
ownership evidence in **Private Support → Account Recovery**. Only the author and
staff can read the request; indexing, activity feeds and watch mail are disabled.
Staff review the evidence and use XenForo ACP's native user merge with the archived
profile as the source and verified current login as the target. The merge preserves
that login and historical author labels, retargets import checkpoints and redirects
old profile URLs. A matching name alone is insufficient. `storm:accounts --stage prod`
performs the explicitly authorized RiotShielder-to-Jerred merge once; beta skips it.

The theme API shares native preferences and a credentialed, no-store viewer
summary with player docs. Account, alerts, conversations, login, and logout use
native forum routes; the response excludes email and message content. Public social cards
use the effective calendar theme, check guest visibility, and cache by content
and renderer/artwork revision. Personal appearance choices do not change cards.

## Configuration and bootstrap

The homepage keeps the chronological news feed and historical posts. Its join
panel links to Java/Bedrock instructions and the first-session guide; gameplay
images are dated archived photographs from the shared theme's `assets/brand`.
The original cloud wordmark follows the existing seasonal colors. Managed styles
set the classic favicon, cloud application icons, metadata card and email logo;
the assembly also supplies the original root favicon and touch icon. Share-image
URLs and cached cards include the shared artwork revision.

Managed navigation keeps the shared Storm order Home, LiveMap, Docs, Stats ahead
of the native forum entries; every release's `storm:configure` reapplies it.
Every public page loads `styles/storm/keyboard.js` from `browser/keyboard.ts`.
It extends XenForo's native menu and off-canvas click handlers. Escape and
tabbing out of a menu return focus to its trigger. The off-canvas menu takes
and keeps focus, closes on Escape and reports `aria-expanded`. The sticky
header's small logo leaves the tab order. Space activates href-less button
triggers such as menu carets, as Enter already does.

That file also reports unexpected script failures on `ts-mc.net` to the
`storm-forum` project in Errors, including those of XenForo's own scripts. It
downloads the reporter, `styles/storm/errors.js`, only after something fails.

Above the 650 px off-canvas breakpoint, tabs that do not fit fold from the end
into a native "More" menu, as on docs and stats; the selected tab stays in the
row. `browser/nav-more.ts` measures the row whenever the header resizes. Without
JavaScript, XenForo's horizontal scroller keeps every tab reachable. The add-on's
`storm_forum.less` styles the More tab, and `styles/frame.less` keeps the 4 px
corner on the selected and open tabs.

The production portal loads `assets/analytics.js`, which injects
`https://t.sjer.red/t.js` only on `ts-mc.net` and only when the browser sends
neither Do Not Track nor Global Privacy Control. Other forum pages, beta, and
localhost do not load portal analytics. Campaign links use `utm_source`,
`utm_medium`, `utm_campaign`, and
`utm_content` to distinguish creatives. The shared browser adapter records
`storm_server_address_copied` only after a successful clipboard write, with
`edition`, `field` (`address` or `port`), and `surface`. Address copies measure
join intent; they do not establish that someone connected to Minecraft. Filter
to `field = address` when comparing conversions so Bedrock port copies do not
count as additional address conversions.

The portal also loads `assets/pinterest.js` with the existing Scout advertiser
tag. It records a PageVisit and one Lead per page after the first successful
address copy, labelled `lead_type = storm_server_address_copied`. Port copies
and repeated clicks do not create additional Pinterest Leads. Local and beta
hosts, Do Not Track, and Global Privacy Control skip the Pinterest tag. Conversion
data contains only the lead type, edition, and a random event identifier. The native privacy page
describes both trackers. This is browser measurement only; no conversion API
or advertising-account automation is involved.

`storm:announce` publishes keyed editorial threads, separate from generated
seed threads. It reads exactly one JSON object on stdin:

```json
{
  "key": "welcome-2026",
  "authorId": 1,
  "node": "news",
  "title": "…",
  "message": "BBCode…"
}
```

`key` and `node` are lowercase slugs; `node` is a managed forum from
`config/forum.json`. The author must be a valid administrator who can post in
that forum. Without `--publish` the command validates through XenForo's native
`Thread\Creator` and prints a preview. `--publish` creates the thread once and
records `stormForumAnnouncements[key]` in the registry under a MySQL lock;
repeating a key returns the recorded thread and preserves later edits and
replies. A recorded key that points at another forum or author fails. `--json`
prints one line: `{"status":"preview|created|existing","threadId":…,"url":…}`.

The reviewed welcome post is `config/welcome-announcement.json`. Preview it
inside the forum runtime with
`php cmd.php storm:announce < /opt/storm-forum/config/welcome-announcement.json`;
after live joining and `/guide` have been verified, add `--publish`. Ordinary
releases never publish it automatically.

Automation calls the `publishForumAnnouncement` activity on the stage's worker
queue (`storm-forum-beta` or `storm-forum-prod`). Workflows import its types
from `@shepherdjerred/storm-forum/contracts`, whose `ForumAnnouncementSchema`
also validates the request at the activity boundary. Invalid requests fail as
non-retryable `InvalidForumAnnouncement`; the activity retries while a release
holds the maintenance fence. It returns `{ status: "created" | "existing",
threadId, url }`, so Temporal retries never post twice.
The native command exits with code 65 and sanitized text for deterministic
request, author, permission, target, and content validation failures. The worker
maps that code to the same non-retryable type. Lock and infrastructure failures
remain retryable.

Product behavior uses typed configuration and the managed `storm` feature flag
namespace. Registration defaults closed. The season flag accepts `auto` or a
catalog ID; registration and calendar flags target the production stage. Automatic
selection uses long festival windows and seasonal gaps in America/Los_Angeles.
The existing minute-by-minute Temporal housekeeping activity reparents followers
only when the effective theme changes. A named operator override also controls
followers; members' explicit themes remain intact. Existing live manual flag
values are preserved until deliberately changed. The
manifest owns native XenForo settings and the direct Minecraft service address.
The status activity reads only the exact Minecraft StatefulSet, then uses private
UDP Query and Geyser probes while the server is ready. It never contacts the
public Java router. The Minecraft plugin filters vanished staff and NPCs before
returning public player identities and occupied arena/RWF games. The forum uses
those identities to render skin heads and count only visible humans in each game.
A shared response identifier prevents the forum from accepting an unfiltered
server during rollout. Java and Bedrock have independent health and reported
versions. `/storm-status/` serves only the public cache and rendered card, with
no game probes. The browser refreshes once a minute while visible and hides live
status, heads, and game summaries after the configured stale interval.
Both cache readers validate aggregate and edition health against the six allowed
combinations in `config/minecraft-status-states.json`.

The worker and PHP reader explicitly migrate the previous v2 name-only cache,
including partial outages without a Java roster. Verified versions survive the
upgrade, but player identities and games require a fresh Query response. Invalid
caches still fail validation. Query contract changes require a compatible forum
runtime release as well as the Minecraft image; publishing the forum image alone
does not advance the production release inventory.

Java players can use `ts-mc.net` through SRV discovery, or `mc.ts-mc.net` on
the default port 25565. Bedrock uses
`mc.ts-mc.net` with the default port `19132`. Saved entries on `30004` still
connect. The website apex is not the Bedrock game endpoint. Production remains running so either edition can
join without a wake-up delay. Cached versions remain labelled as last verified
during outages.

Production prerequisites can be prepared with
`scripts/onepassword/with-service-account.sh bun packages/storm-forum/scripts/prepare-production.ts <fresh-upload> <style-exports> <private-output-directory> --apply`.
It verifies and uploads the private bundle, provisions the dedicated runtime item
and scoped storage identities, and emits only release pins. Credentials travel
through process pipes and memory; the matching `"storm-forum-prod"` SMTP client
entry lives in `mail-secrets` (`MAIL_CLIENTS_JSON`). Reload the S3
gateway after its mounted identity configuration updates, then commit the
production release entry using the image digest published by CI.
For an existing installation, `--publish-only` packages, uploads and checks the
new private bundle without changing runtime credentials or storage identities.

The dedicated stage-specific 1Password item supplies these required fields:

| Fields                                            | Consumer                                                                |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `DB_PASSWORD`, `MARIADB_ROOT_PASSWORD`            | Forum and database bootstrap                                            |
| `BUNDLE_ACCESS_KEY`, `BUNDLE_SECRET_KEY`          | Private bundle reader, scoped to the release bucket                     |
| `MAIL_SMTP_USERNAME`, `MAIL_SMTP_PASSWORD`        | `@shepherdjerred/mail` (`mail.mail.svc.cluster.local:25`) STARTTLS auth |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`      | Required registration challenge                                         |
| `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Fresh-install administrator, release job only                           |
| `STAGING_HTTP_AUTH`                               | Beta ingress password file                                              |

Database, bundle, and Temporal connection locations are bootstrap inputs
declared by the homelab chart. Credentials are references in configuration and
injected into native mail/CAPTCHA options in memory, never stored in `xf_option`.

Players can open **Link Minecraft** from their forum account menu and redeem the
one-time code with `/forum link <code>`. The code expires after ten minutes.
The forum stores the verified UUID for Stats and the verified name for LiveMap.
Stats uses the signed-in viewer’s link to offer **My stats**, **My friends** and **My connection**.
Each GET to `/storm-stats/social` or `/storm-stats/connection` resolves the current verified link again,
including for moderators. The forum selects the UUID for the internal
Stats owner listener on port 7423. The browser sends no player identifier.
Both responses are private and uncached. Connection history includes the player's
latest 12 visits, saved ping readings, eligible group comparisons and any unexpired
support codes. The social response contains the player's current mutual
friends and their shared time in known worlds over the last 30 days.
If the friendship snapshot is missing or over ten minutes old, the forum
reports that the list is unavailable.

The `storm-forum-minecraft` 1Password item supplies
`STORM_FORUM_MINECRAFT_LINK_TOKEN` to the Paper server and forum web container.
Only the Minecraft workload can reach the account-linking listener on port 8083. The separate public announcement feed returns the latest guest-visible
thread from the announcement forum.

## Storage and recovery contract

The database and writable files have separate NVMe claims. Velero's scheduled
backups are their only backup; the forum takes no snapshot of its own. A
release closes requests and waits for the maximum request lifetime before it
migrates. Release journals written before this change may still name an
original release and snapshot; those fields parse and are no longer used.
Completed bootstrap Jobs remain unchanged until the next explicit release.
The ArgoCD application preserves `/spec/template` only for the inventory's exact
versioned Job name. A new release ID creates a new Job with its full declared
template; Job status and health remain part of reconciliation.

Beta declares both primary and recovery PVC pairs so changing the selected pair
cannot prune the original data. Production releases cannot select the recovery
pair.

## Development

Run the root workspace setup, then `bun run build`, `typecheck`, `test`, and `lint`
from this package. `lint` also fails on PHP that PHP-CS-Fixer would change; run
`bun run format` to fix it. `mise install` provides PHP and Composer, and the
scripts install the tools from `composer.lock` into `node_modules/.composer`.

`lint` also type-checks the PHP with PHPStan at level 10 with its strict rules
(`phpstan.neon`; `bun run phpstan` runs it alone). XenForo is proprietary, so
PHPStan reads hand-written declarations of the classes we use; see
[`stubs/README.md`](stubs/README.md) before you change one. Findings that existed
when the check was added are in `phpstan-baseline.neon`:

- A new finding fails. Fix it; `@phpstan-ignore` comments are banned.
- A fixed finding also fails until it leaves the baseline. Run
  `bun run phpstan:update-baseline`, then, from the repository root,
  `bun scripts/tools/quality-ratchet.ts --tighten-phpstan-baseline`.
- The root quality ratchet fails when a file's total in the baseline rises.

None of these tools, nor the stubs, enters the runtime image. Build the runtime
with:

```sh
docker build --target image -t storm-forum:dev -f packages/storm-forum/Dockerfile .
docker build --target smoke -f packages/storm-forum/Dockerfile .
bun packages/storm-forum/scripts/local-integration.ts /absolute/private/xenforo/upload --preview
```

To build the private style archives from tracked source, add
`--export-styles .local/storm-flexile/exports` to the integration command. This
prints both checksums and copies the exports before checking the manifest pins.
After changing the theme, review the generated checksums, update both style pins
in `config/forum.json`, and rerun the harness. The builder requires a disposable
localhost installation. Its native template anchors fail explicitly if a
XenForo upgrade changes the underlying layout. Keep generated exports and the
licensed input distributions out of Git; `.local/` is excluded from Git and the
Docker context. The theme source and builder are version-controlled.

The upload directory must contain both `vendor/` archives. For a new XenForo
version they do not exist yet: put placeholder files there, export, pin the new
checksums, rebuild the image, copy the exports into `vendor/`, and run again.
Add `--upgrade-from <older-upload>` to install that release first and run every
check on the upgraded database.

The integration harness uses random credentials and isolated, disposable Docker
containers. It exercises actual XenForo entities, repeated configuration, private
support, new-account restrictions, and promotion criteria. Theme builds also
exercise all 42 managed styles, parent migration, inherited palettes, repeated
imports, preserved member choices, follower transitions and rejection of missing
styles or altered/incompatible archives.
The optional preview
binds only localhost. Ctrl-C removes its exact containers and network. Outbound
delivery through `@shepherdjerred/mail` (`mail.mail.svc.cluster.local:25`) still
requires deployment acceptance.

To test signing in with a Storm account, pass `--account-sign-in` instead. It
skips the other checks and runs `test/account-signin-http.ts` against
`test/fake-storm-account.ts`, a stand-in OAuth2 server with made-up accounts.
Add `--preview` to keep that forum open for a browser. The cases cover existing,
two-step, banned, staff and new members, promotion to staff by five routes,
unlinking, merging and deleting, and the one-minute pass that tells the account
site who is signed in to the forum.

No deployed stage has this sign-in. It needs `STORM_FORUM_ACCOUNT_ORIGIN` (an
exact `https` origin), `STORM_FORUM_ACCOUNT_CLIENT_SECRET`,
`STORM_FORUM_ACCOUNT_PASS_KEY`, the provider switched on, and the account site's
origin in the `form-action` of `runtime/nginx.conf`. Without that origin, Chrome
and Safari block the redirects.

While it is on, staff are guests on the public forum unless their session, or the
"Stay logged in" that started it, began with their forum password or a passkey.
Emailed login links, Storm accounts and a "Stay logged in" from before it was
turned on do not count, so staff log in once more. The same rule decides who gets
a pass. Being able to see a staff forum, or other people's threads in a private
one, counts as staff.

**The switch** is in the admin panel under Setup, Connected accounts, Storm
account: tick "Let members sign in with a Storm account" and save. It takes the
"Manage users and moderators" permission. The add-on creates the provider switched
off, and later releases leave it as it is. It cannot be switched on while the
settings above are missing or the keys are shorter than 32 characters. To switch
it off, clear the box and save. That works without the settings too, when XenForo's
own "Deactivate" does not.

If the settings go away while the box is ticked, sign-in stops, and it starts again
when they come back.

**Turning it off** is safe: from the first Storm sign-in the staff check stays on
for good, because sessions outlive the switch. Without the client secret "Stay
logged in" no longer counts, so staff log in again for each browser session.

Clear the box first. The forum then stops offering the sign-in and the link to
`/accounts/forum/remove`, which the account site no longer answers once it is off
too. Bans and new passwords still end Storm sessions while the box is clear.
Password emails that were already sent keep the link, and it leads to a 404 until
sign-in is back on.

**An older image has no such check.** Before one serves a page, turn sign-in off
and then end every session. Do it again after restoring a database backup, which
brings its sessions back:

```bash
kubectl --context admin@torvalds -n FORUM_NAMESPACE exec deploy/storm-forum-web -c php -- php -r 'require "/app/forum/src/XF.php"; XF::start("/app/forum"); $db = XF::setupApp("XF\Cli\App")->db(); $db->query("DELETE FROM xf_session"); $db->query("DELETE FROM xf_user_remember");'
```

**Before promoting someone,** ask them to open "Password and security" and delete
every passkey they do not recognise. A passkey counts like the password, and a new
password does not end it.

**If someone else got into an account,** the order matters: remove the link, then
change the password, then delete unknown passkeys. While the link is there its
owner can sign in again after every password change. Links end on the account site
at `/accounts/forum/remove`, which sends the member to `/storm-sign-out-others/`
here to end their other sessions. The forum points there from the connected
accounts page, the security page and its emails.

**Keep `storm:configure` under maintenance,** as the release job does. The staff
check needs every staff forum that `config/forum.json` names. If one is missing
from the configured forums, every page fails with a 500 for logged-in members.

A new link always takes the forum password, and the member is told by an email
that is queued with the link. XenForo lets a member who has no forum password add a
passkey without confirming anything, so the add-on makes them request one first.

Every sign-in through a link asks the account site again, because XenForo keeps its
first answer in the session. If it does not confirm exactly that link, or does not
answer, nobody is signed in, so Storm sign-in to the forum stops while the account
site is down or limits reports. Forum passwords keep working. A link whose report
was lost takes the forum password once more.

**The forum also tells the account site when Storm sessions must end.** Someone can
sign in to a Storm account as a forum user, so these end the sessions that began
that way: a ban, a new password, `/storm-sign-out-others/`, a disabled, rejected or
security-locked member, and a deleted or merged one. Each message is saved in
XenForo's job queue with the change and sent to `/login/forum/ended` by the
minute-by-minute housekeeping, so the forum never waits for it. Anything but a 204
is tried again, at most ten minutes apart, for 13 hours: by then those sessions are
over. A message that still fails after about 15 minutes, or is given up, is recorded
for the error importer without the member's ID. A slow answer, or none, holds back
the other messages until the next minute, so emails in the same queue still go out.
A member can sign out their other browsers once a minute.

Nothing is sent for:

- **Rows changed straight in the database,** such as by the command above. Run
  `storm-account --end-forum-sessions` on the account site as well.
- **Anything that happens while sign-in is off.** Run the same command before you
  turn it on again.
- **A removed link.** That is for signing in to the forum, not the other way round.
- **Logging out, or a ban that runs out.**

A link report that the account site does not accept is recorded for the error
importer. Only 400 and 409 undo a new link.

Homelab charts and ArgoCD applications consume static stage policy at
`packages/homelab/src/cdk8s/src/resources/storm-forum/releases.json`: storage,
ingress and provisioned credential item IDs. PostgreSQL freezes the selected
original image, licensed bundle and previous release tuple. The chart requires
those exact Helm inputs; source generation neither reads PostgreSQL nor embeds
selected release pins. Initial bootstrap uses an explicit validated descriptor
outside Git, followed by independent runtime baseline verification.
Temporal schedules begin paused and are enabled only after stage acceptance.
