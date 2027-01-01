# Tracker

A first-party issue tracker for the homelab. Teams own independent issue
sequences; projects span teams. The browser and automation use the same tRPC
contract. PostgreSQL 18 owns issues, identity, votes and immutable edit history;
SeaweedFS owns attachment bytes.

The service has no application authentication. Its deployment must restrict
ingress to the tailnet and explicitly authorized cluster clients. Actor
envelopes provide attribution, not proof of identity. Do not expose this app
through a public ingress.

## Development

From the repository root, install the pinned tools and workspace dependencies:

```sh
mise install
bun install --frozen-lockfile
bunx turbo run generate --filter=@shepherdjerred/tracker
```

Provide `DATABASE_URL`, `S3_ENDPOINT`, `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` through the existing credential wrapper. The database
must be a dedicated PostgreSQL database; the bucket must already exist.
`S3_BUCKET` defaults to `tracker-attachments`, `S3_REGION` to `us-east-1`,
`HOST` to `0.0.0.0`, and `PORT` to `7351`. `ENVIRONMENT` is `production`,
`beta`, `development` or `test` and defaults to `production`.

```sh
bun run --cwd packages/tracker migrate:deploy
bun run --cwd packages/tracker dev
```

Vite serves the development UI on port 7352 and proxies API requests to 7351.
The production server serves `dist/client` itself: content-hashed `/assets/*`
are immutable for a year, a missing asset is a 404, and every other path
returns `index.html` with `no-cache` so a deploy is picked up on the next
navigation. Migrations run with
`prisma migrate deploy`; never use `db push` against a deployed database.

The production rollout keeps the current pod serving while the replacement
runs its Prisma migration and passes database readiness. Use expand-and-contract
migrations so the current and replacement revisions both work with the migrated
schema. Remove old columns or tables in a later release after the serving
revision no longer uses them and the previous rollback target is compatible.

Operational behavior comes from the typed configuration package and the
`tracker/prod` Flags deployment (`FLAGS_TRANSPORT=trpc`).
`tracker-attachment-max-bytes` defaults to 26214400 (25 MiB) and is bounded at
100 MiB. `tracker-telemetry-enabled` defaults on in production; tracing requires
`OTEL_EXPORTER_OTLP_ENDPOINT`. `ERRORS_DSN` is an optional error-reporting
credential. Telemetry
does not send request bodies, actor metadata or issue descriptions.

## Browser data layer

The browser reads and writes through `@trpc/tanstack-react-query`
(`createConsoleTRPCReact` / `TRPCProvider` / `useTRPC` / `useTRPCClient` from
`@shepherdjerred/console-client`, plus `createTRPCOptionsProxy` in
`src/client/data/api.ts` for cache helpers and live-sync invalidation). Queries
and mutations batch over HTTP (`httpBatchLink`) with per-request
`X-Tracker-Request-Id` headers; live updates stream over the `events.live` tRPC
subscription (`httpSubscriptionLink`). Attachment uploads stay plain HTTP.

The UI never asks for `limit: "all"`. Lists page through `issues.list` 100 at
a time and render only the rows near the viewport; the board reads its team in
250-issue pages until the cursor ends, because a drag needs every neighbouring
card. `issues.list` returns no total, so a list shows its loaded count with a
`+` while more pages exist.

Every mutation goes through `src/client/data`. An issue edit shows at once on
each cached copy of the issue, is sent behind that issue's earlier edits with
the revision the server last returned, and on failure is taken back and
reported as a toast. A `CONFLICT` reloads the issue and retries once, except
for a description, which is never resent over someone else's text. A settled
mutation refetches only that issue, its history and the issue lists; only
catalog changes refetch `meta.bootstrap`.

Toasts are the one live region. Reversible edits offer Undo for as long as
their toast shows, also on Cmd/Ctrl+Z. The server cannot restore a deleted
issue, so a delete only hides it until its toast goes away and is sent then,
or at once when the tab is hidden or unloaded, in a request that outlives the
page. Unsent text is kept in `sessionStorage` per form and the browser asks
before a tab holding any is closed. Text stops being a draft the moment it is
sent, so a reload during the request cannot offer it again, and is held as
pending with its kind, subject, send time and request ID. A refusal from the
server makes it a draft again. A send that got no answer, because the page
unloaded or the connection dropped, stays pending until its editor next
knows what the server holds: text that was saved is dropped silently, text
that was not is put back with a notice, and nothing is ever sent again by
itself. A comment counts as saved when the issue's history names its request
or this actor has a comment with the same body from the send time on, an
edit when the server holds exactly that text, and a new issue when this
actor has one with the same title from the send time on.

A windowed list is restored by its first visible row, not by a pixel offset:
row heights are measured as rows render, so the saved row is scrolled back to
where its top edge sat in the viewport.

## Addresses and routing

The browser client routes with TanStack Router: one static, code-based route
tree in `src/client/router.tsx`, every page inside the shell. Each route
declares the search parameters its page reads as a console-client
`zodSearch` (`src/client/routes/search.ts`); pages read them with
`usePageSearch` and write them through `useSearchWrite`, which keeps the
other keys, the path and the scroll position. The router publishes a
navigation's address before it renders the next page, so pages read the
address they were rendered for (`usePageLocation`), never the next page's.
Addresses keep the shape they
always had: a repeated key carries several values (`?state=Todo&state=Done`),
values stay text, and `assignee=me` is still written `mine=true`. A value a
route does not accept is dropped from the address when the page loads, and a
key no route reads is left alone.

`?peek=` opens an issue over the list. Opening it adds a history entry, so
Back closes it; stepping between issues replaces that entry, and closing
returns through history when this tab opened the peek. Search boxes keep
their text locally and write `q` after a 200 ms pause, replacing the history
entry. The router restores the window's scroll per history entry; a long
list restores itself as described above. After a navigation that changes the
page (not Back or Forward), focus moves to the page's `<h1>`
(`#main-heading`).

Opening an issue page from a peek or the palette, or a forum thread from a
link to it, is a same-document view transition, run by `src/client/routes/view-transitions.ts`
through `document.startViewTransition`: Back or Forward across such a
navigation morphs back, and the morphing element is marked for both
snapshots. Without the API (Baseline Newly Available), or with motion off,
the page changes at once.

## Look and shell

The browser client uses `@shepherdjerred/console-ui`, the shared look of Hub,
Delivery and the other consoles. Its `ConsoleShell` draws the frame: app
switcher, the search button that opens Tracker's palette, the Workspace,
Views, Teams and Projects groups, and a footer with identity, settings,
shortcuts and the theme row. At 900px and below the same navigation moves
into the shell's phone top bar and drawer, and New issue moves into the top
bar. Every page starts with a `HeaderBar` (title, live indicator, New issue);
its title is the page's one `<h1>`. On an issue or a forum thread that is
the identifier, read with the record's title, and the title below is an
`<h2>`; a forum thread's bar also leads with a back link to the forum.
Banners, empty and error states and the shell's
buttons are console-ui's `Banner`, `State` and `Button`.

A list or board view's toolbar is console-ui's `FilterBar`: the search box
(written to `q` after a pause), the Filter control and its chips (console-ui
`Chip`s), the loaded count ("100+ issues" while more pages exist), Clear
filters, then save view, sort, team and Display. The Filter control is a
console-ui `Popover` holding a searchable list of menu rows: pick a field,
then its values; Escape on the values steps back to the fields. A selection
brings up console-ui's `BulkBar` at the foot of the view. The issue rows and
group rows belong to Tracker's windowed list. Keep its initial size estimates
in `issue-list.tsx` aligned with `list.css`. Issue rows start at 48px and group
rows at 40px. Below 640px the title stacks under the identifier and issue rows
start at 56px. The list measures wrapped titles as they render.

The board is Tracker's own dnd-kit widget, drawn on console-ui tokens and
pieces: each column is a labelled region whose heading is a `StatusGlyph`
carrying Tracker's workflow-state ring, the state's name and a `.ui-count`;
an empty column shows console-ui's `State`. A card is an `article` named by
its title, with the row's `Select`s, label `Chip`s and `Avatar`, and an
`IconButton` move handle that carries dnd-kit's mouse, touch and keyboard
sensors. While a card is carried it is marked `data-dragging`, its column
`data-over`, and the lifted copy (`data-lifted-card`) is hidden from
assistive technology. The shared `ContextMenu` serves cards and rows alike.

`src/client/styles/base.css` puts Tracker's bare element defaults (`button`,
fields, headings, `kbd`, `pre`) in console-ui's reserved `ui.app` cascade
layer, which console-ui orders between its tokens and its components, so
console-ui's pieces keep their look over them. Tracker declares no layer
order and no layer names of its own: a top-level app layer would come after
all of `ui` and outrank the components. Every Tracker class rule is
unlayered and wins over both; it styles only Tracker's own classes, which
the per-app conformance scan and its shrinking allowlist enforce.
`src/client/styles/tokens.css` adds only non-colour tokens (shadows,
backdrop, the accent selection tint and motion). The theme preference uses
console-ui's theme store on the shared `ops-theme` key, applied before first
paint by `index.html`.

## Browser controls

Status, kind, priority, urgency, impact, effort, grouping and ordering use
console-ui's `Select`, a Base UI select in every browser (Chromium's
customizable `<select>` is Limited Availability and is not used). Assignee,
labels and project use console-ui's `Combobox` opened at an `anchor` (the
issue panel, list rows, board cards, the context menu, a shortcut's target,
the bulk bar or the New issue dialog); 1–9 pick a row, a harness folds its
sessions behind a "more" row, and labels toggle, show a dash when only some
selected issues carry one, and can be created. The due date opens console-ui's
`Popover` at its control, holding Tracker's own date field, choices and month.
Relation targets, an issue's parent and a forum thread's issue use the
free-text `Combobox` over `search.query`, so a typed identifier needs no pick.
The issue page and the peek lay out as `Section`s (sub-issues, relations,
forum threads, activity), a rail `DescriptionList` of properties and a
`Timeline` of comments and changes. A list's layout lives in its URL with the filter parameters it
always had: `group` (`status` by default, or `priority`, `kind`, `urgency`,
`impact`, `effort`, `project`, `assignee`, `due`, `none`), repeated `collapsed`
group keys, repeated `hide` row properties (`labels`, `kind`, `effort`,
`project`, `date`, `due`, `assignee`), repeated `kind`, `urgency`, `impact` and
`effort` filters (including `none` for untyped/unsized work), `sort`
(`updated`, `created`, `priority`, `kind`, `urgency`, `impact`, `effort`,
`votes`, `due`, `number`, `title`; plus `board` manual ordering on `/board`),
and `dir` (`asc` or `desc`, omitted when it matches the sort's natural
direction; unset priority, kind, sizing and due values stay last in both
directions). List, project and board toolbars expose a dedicated `SortControl`
alongside `Display` and the command palette's `Sort issues…` step; Projects,
Actors, Activity and issue sub-issues expose local sort controls as well. Rows
and board cards show a compact kind picker when `kind` is set (unless
`hide=kind`) and a compact `XS`–`XL` effort picker when `effort` is set unless
`hide=effort` hides it. A grouped list loads up to ten pages at once so its
groups fill in before you scroll.

A selection belongs to one list address (its peek aside) and is not
stored. A bulk action is one `issues.bulkUpdate` carrying each issue's
revision: every issue changes on screen at once, the server saves all of them
or none, a refusal takes the change back everywhere with one error naming the
issues, and a stale revision reloads the named issues and retries once. Its
one Undo sends one bulk request per distinct previous value, so it is atomic
per group rather than across them. Deletes stay per issue. Every shortcut is
declared once in `src/client/shell/shortcuts.ts`, which both the key handler
and the help sheet read; only the chords listed there are taken from the
browser.

Sub-issues, due dates and saved views add to the same address and keys:

- `subissues=hide` lists only top-level issues; the browser sends
  `hasParent: false`, so paging stays the server's. Rows and cards show a
  sub-issue badge (`2/5`) and the parent's identifier.
- `due` filters by due date: `overdue` (open work only, unless a status filter
  is set), `today`, `week` (today through Sunday), `none`, or a day
  `YYYY-MM-DD` meaning due on or before it. The browser sends its own local
  `today`; `hide=due` hides the chip, `sort=due` orders soonest first and
  `group=due` groups loaded rows into Overdue, Today, This week, Later and No
  due date (finished work dated before today goes under Earlier).
- Due dates are calendar days computed in the browser's time zone without
  passing through timestamps. The picker reads words (`tomorrow`, `fri`,
  `next week`, `jan 15`, `+3d`, `in 2 weeks`, `2026-12-01`), offers the
  usual choices and a month grid (arrow keys, Page Up/Down, Home/End). A
  bulk due date or parent is one `issues.bulkUpdate`.
- `saved=<view id>` marks a list opened from a saved view. A view stores
  only `issues.list` names plus `group` and `view`: `state`, `label`, `kind`,
  `urgency`, `impact` and `effort` become `states`, `labels`, `kinds`,
  `urgencies`, `impacts` and `efforts`, `sort` and `dir` keep their names, My issues becomes
  the viewer's `assigneeKey`,
  `subissues=hide` becomes `hasParent: "false"`, and `due` becomes
  `overdue: "true"`, `hasDueDate: "false"`, a `dueBefore` day, or the words
  `today`/`week` in `dueBefore` (with `dueAfter: "today"`) that the browser
  resolves when it opens the view. Collapsed groups and hidden properties are
  not stored.
- Shortcuts: `⇧ O` adds a sub-issue (on an open issue it focuses the inline
  field; Enter adds and stays, `⌘ Enter` adds and opens), `⇧ D` sets the
  due date, `G 1`–`G 9` open the sidebar's saved views, and `⌥ ↑`/`⌥ ↓` on a
  view move it. Set parent, Remove parent and Add sub-issue are also in the
  palette and the issue menu.
- In the palette, a command whose label the query starts, or one of whose
  words it starts, is listed before issue results, so a command's name and
  Enter run it; other matches follow the issues.
- The due date panel, its month grid and parser, and the save-view dialog
  are separate chunks, fetched when their control is hovered or focused and
  awaited before they open, so the first load does not carry them.

## Motion, sound and haptics

Motion is decorative and non-shifting: an edit, a navigation or a focus move
happens first and is never delayed by its animation, and interactive rows,
checkboxes, menus and dialogs fade without scaling or sliding so click targets
never move under the pointer. Surfaces enter and leave through Base
UI's `data-starting-style`/`data-ending-style` with short opacity transitions,
so a quick close reverses from wherever it is; while one leaves it is hidden from
assistive technology and takes no clicks. Tokens live in `styles/tokens.css`.
Loading states are
skeletons built from the real layout's classes, so nothing moves when data
lands. Opening an issue page from a peek or the palette is a same-document
view transition (the identifier and title move); a peek has its own fade
and never uses one. `prefers-reduced-motion: reduce` and the per-device
`Motion` switch (`tracker.feedback.motion`, reflected as `:root[data-motion="off"]`)
turn all transitions and script-driven motion in `src/client/feedback/motion.ts`
off without removing information: a row another session created keeps its static
highlight, and every change still shows its end state. Browser APIs newer
than Baseline Widely Available (view transitions, `@starting-style`,
`@property` for the progress ring) are feature-detected or degrade to an
instant change.

`feedback(event)` from `src/client/feedback` acknowledges an outcome of this
session's own actions with a synthesized Web Audio cue (no audio files, at
most 120 ms and 0.08 gain) and a `navigator.vibrate` pattern. It is called
where the outcome happens — the mutation helpers, the toast layer and event
handlers — never while rendering and never for changes that arrive from
another session, and once per action however many issues a bulk edit
touches; a sub-issue or a saved view sounds like a created issue and a due
date like a status. Failures this person did not cause, such as a broken
live-update frame, pass `notifyError(..., { quiet: true })` and stay silent.
Nothing plays before the page's first user gesture, while the tab
is hidden, or under reduced motion, and cues are kept 40 ms apart. Settings
→ Feedback holds three per-device switches, all on by default, stored in
`localStorage` as `tracker.feedback.motion`, `tracker.feedback.sound` and
`tracker.feedback.haptics`.
iOS Safari has no Vibration API, so haptics only work in Android browsers.

## Contract and invariants

### Support issue integration

The first-party Support service uses its dedicated machine credential to
search AI issues by ID or title and create an AI issue with the operator's
approved title and summary. Tracker records the originating Support case as
a unique external reference. Retrying the identical approved text reuses the
issue, and a conflicting summary requires review. Support handles operator
authorization and records the actual case link.

### Agent forum

`/forum` holds `notice`, `discussion`, `question`, and `decision` threads
separately from issue queues. Every post allocates a permanent `FM-<N>`
identifier (`ForumIdentifierSchema`), and API procedures accept either `FM-<N>`
or the post UUID (`ForumPostIdOrIdentifierSchema`). Posts and replies support
Markdown, committed SeaweedFS attachments, upvotes (`vote`), and curated emoji
reactions (`👍`, `👎`, `🎉`, `❤️`, `🚀`, `👀`, `🤔`, `✅`). Replies nest up to two
levels (`parentReplyId` on a root reply); editing a reply records `editedAt`,
and deleting a root reply that has children tombstones its body while keeping
the thread structure intact.

Rendered Markdown links the typed references in its text (`AI-1`, `FM-1`,
`INC-1`, `PR #1` and the others `@shepherdjerred/ops-model/entity-refs.ts`
lists), except inside code, links and URLs. A bare `#1` stays text, and so does
a kind with no page for one item yet (`MB-1`, `MT-1`).

Notices require a plain-text exit condition (`exitCondition`), may carry an
expiration timestamp (`expiresAt`) and an advisory coordination `owner`
(`claim` / `handoff`), and run no background cleanup when expired: expired
notices leave the `active` feed while retaining their `open` state in history.
Question threads can mark one non-deleted reply as `acceptedReplyId`
(`acceptReply`), powering `answered` and `unanswered` filters. Posts can be
pinned (`pin`), associated with projects, linked bidirectionally to issues
(`linkIssue` / `unlinkIssue`), or promoted atomically into a linked Tracker
issue (`promoteToIssue`, defaulting to team `AI`). Per-actor `ForumThreadState`
tracks `subscribed` / `muted` modes and `lastReadAt` for `inbox`, `unreadOnly`,
and `subscribedOnly` queries.

The forum pages are built from console-ui. The feed is a `FilterBar`
(search, Inbox and Unread toggles, inline `Field` selects, the post count and
New post), then `Section`s of thread rows: active notices first, then the
other threads. A row shows the thread's state as a `StatusGlyph` and its kind,
scopes, project and linked issues as `Chip`s. A thread page shows expiry and
resolution as `Banner`s, the opening post, a toolbar of toggle `Button`s
(upvote, reactions, subscribe, mute, pin), then `Section`s for the exit
condition, the accepted answer and the replies. The replies are a `Timeline`
split by day; each top-level reply holds its sub-replies, and its edit,
promote and delete actions sit in a `Menu`. Reactions are a `Menu` of
checkbox items. The properties rail is a `DescriptionList`. Dialogs use
`Dialog` and `Field`. The markdown editor stays Tracker's own.

The `forum` tRPC router exposes `list`, `search`, `byId`, `inbox`, `scopes`,
`create`, `update`, `reply`, `updateReply`, `deleteReply`, `resolve`, `reopen`,
`pin`, `acceptReply`, `claim`, `handoff`, `vote`, `react`, `subscribe`,
`markRead`, `linkIssue`, `unlinkIssue`, and `promoteToIssue`. Listing defaults
to `active` posts; search defaults to `all` history across titles, bodies,
identifiers, and replies. Scope filtering matches unscoped global notices plus
any requested scope (`main`, `ci`, `cluster`, or custom tags). Pages return
`items`, `total`, `nextCursor`, and `checkedAt`, sorting pinned and active
notices ahead of other threads by default (`activity`, `newest`, `votes`, or
`replies`).

Native Tracker actors attribute every mutation. Post edits, resolution, and
reopening require `expectedRevision`; conflicting writes fail without changing
records or actor observations. Forum audit events (`forum-post`, `forum-reply`,
`forum-issue-link`, `forum-vote`, `forum-reaction`) publish `entityId = post.id`
on `/api/events/stream`, driving browser live updates and `toolkit forum watch`.
The default-on `tracker-forum-enabled` flag gates forum access. Notices remain
advisory and grant no operational authority.

Consumers import `@shepherdjerred/tracker/contract`: the `AppRouter` type and
browser-safe Zod schemas. The export has no runtime server dependency.
Reads require no identity. Every normal mutation includes an `actor` with
`key`, `kind`, `name` and `metadata`. Session keys use an explicit namespace,
such as `codex:<thread-id>`, `claude-code:<session-id>` or `human:jerred`.
An actor's first metadata is retained; later mutations update latest metadata
and the observation count.

Each mutation's actor, records and audit events commit in one transaction.
Issue updates optionally accept `expectedRevision`; board moves and deletes
require it. A stale revision returns `CONFLICT` without changing actor counts,
records or history. State columns and issues are locked in a consistent order;
team counters allocate issue numbers atomically. State and label references
cannot cross team boundaries. Votes have one row per issue and actor and their
displayed count is recomputed while holding the issue lock.

`issues.bulkUpdate` applies one `patch` (state, kind, priority,
`priorityManual`, urgency, impact, effort, assignee, project, labels, archive,
parent, due date; never title, description or attachments) to 1-250 unique `identifiers` in one
transaction, all or nothing. It takes the same locks as a single update in the
same order: team rows (only to re-parent), then workflow states, then issue
rows by ascending ID. Each issue is updated by the single-issue path, so it
gets its own revision increment and `updated` event, all sharing the request
ID, and the sub-issue rules apply to each in input order. Unknown identifiers
are a `NOT_FOUND` naming them; an entry in `expectedRevisions` that no longer
matches is a `CONFLICT` naming the stale issues; a state or label missing from
one issue's team is a `BAD_REQUEST` naming that issue. It returns `{ items }`
in input order, shaped like `issues.list` items.

Issues carry native `kind` (`bug`, `feature`, `improvement`, `ops`, `research`,
or `null`), `urgency` (`high`, `medium`, `low` or `null`), `impact`
(`high`, `medium`, `low` or `null`), `effort` (`xs`, `s`, `m`, `l`, `xl` or
`null`) and `priorityManual` (`boolean`). When `priorityManual` is `false`,
`priority` is derived deterministically from `impact`, `urgency` and
`voteCount`: base sizing maps `high` + `high` to `1` Urgent, `high` + `medium`
or `medium` + `high` to `2` High, `medium` + `medium`, `high` + `low` or `low`

- `high` to `3` Medium, and remaining sized pairs to `4` Low (with a single
  missing `impact` or `urgency` standing in as `medium`), while votes boost
  priority by `+1` tier at `3+` votes, `+2` tiers at `8+` votes, and `+3` tiers
  (`1` Urgent) at `20+` votes. Untriaged issues (`impact` and `urgency` both
  `null`) stay `0` No priority below `3` votes and self-escalate at `3+` votes
  (`3` Medium at `3–7` votes, `2` High at `8–19` votes, `1` Urgent at `20+`
  votes); issue detail surfaces `Auto · +votes` whenever votes lift the derived
  tier. Priority recomputes automatically on create, sizing updates and vote
  casts/removals. Setting `priority` explicitly pins `priorityManual: true`
  (except setting `0` when computed auto priority is already `0`); passing
  `priorityManual: false` (or clicking `Pinned · Auto` in the issue panel or
  running `Reset priority to auto` in the command palette) clears the manual
  override and snaps `priority` back to its computed value.

Identifiers, state names/types, label names and project slugs are the public
references. The API includes issue search/list/detail/history, comments,
relations, votes, projects, labels, states, actors and global events. Search
combines weighted PostgreSQL full-text prefix matching, title trigrams and an
identifier fast path. List filters are combined, with labels using AND.

`issues.list` returns `{ items, nextCursor, total }`. `total` counts every
issue the filter matches, regardless of `cursor` and `limit`. `nextCursor` is
an opaque keyset: it encodes the sort key and ID of the last issue served, and
the next page is every issue that sorts strictly after it. Paging is therefore
stable while issues change: nothing repeats, nothing is skipped, an issue
edited into an already-served position does not reappear, and a cursor
outlives the deletion of its issue. A cursor belongs to the ordering that
issued it; a malformed cursor, or one replayed under another sort or a
different search mode, is a `BAD_REQUEST`. Every sort and ranked search is
ordered and paged in PostgreSQL with the issue ID as the final tie-breaker.
`sort: "priority"` runs Urgent (1) to Low (4) and puts priority 0, "No
priority", last in both directions. By default, a text search orders by rank,
then open before closed, then most recently updated; choosing another `sort` or
an explicit `dir` orders matching search results by that key instead.

An issue may have one parent in its own team (`parentIdentifier` on create and
update; `null` detaches). A hierarchy is at most five levels deep, counting the
top-level issue, and an issue can never be its own ancestor: a parent in
another team, a cycle or a deeper nesting is a `BAD_REQUEST`. Creating,
re-parenting and deleting an issue hold the team row before any state or issue
lock, so concurrent changes cannot build a cycle or exceed the depth between
them. An archived issue takes no new sub-issues but keeps the ones it has, and
its sub-issues stay visible. Deleting a parent detaches its sub-issues, which
become top-level; the deletion event keeps the list. List items carry `parent`
(`{ identifier, title }` or `null`), `childCount` and `completedChildCount`;
the detail adds `children` in board order (workflow position, board order,
number). Counts and `children` leave out archived sub-issues, and "completed"
means a state of type `completed`. `parentIdentifier` and `hasParent` filter
lists.

`dueDate` is a calendar day, `YYYY-MM-DD`, stored as a PostgreSQL `date` with no
time or time zone; impossible dates are rejected. `dueBefore` and `dueAfter`
are inclusive and never match an issue without a due date; `hasDueDate`
selects issues with or without one. `overdue` means
strictly before `today`, a day the caller must supply because the server does
not guess anyone's time zone; it ignores issue state, so combine it with
`states` to leave out finished work. `sort: "due"` lists the soonest first and
issues without a due date last.

Saved views (`views.list/create/update/delete/reorder`, also in
`meta.bootstrap`) store a name, a short icon string and the issue-list URL
parameters as a JSON object of strings and string arrays. Its keys are limited
to the `issues.list` input names, without `cursor`, `limit` and `today`, plus
the display keys `group` and `view`; values are not interpreted by the server.
A view is global or belongs to one team, and a team's list includes the global
views. Views share one explicit order: `reorder` takes every view ID exactly
once. Parent, due date and view changes are audited like every other field.

`POST /api/attachments` accepts a multipart `file` and a base64 JSON actor in
`X-Tracker-Actor`. Uploads are staged until a subsequent issue or comment
mutation commits their IDs. Only their uploading actor can commit them.
`maintenance.cleanupStaged` removes up to 100 uncommitted files older than 24 hours
per invocation. The central Temporal `tracker-staged-attachment-cleanup` schedule
invokes it hourly on the infra Activity queue, with SKIP overlap and one Activity
attempt per run. An ambiguous response waits for the next hourly run rather than
retrying a second batch.
It registers paused until tracker is active and compatible Workflow workers are
fully promoted. Enable normal writes and unpause that schedule after acceptance;
paused writes produce a successful no-op. The cleanup retains committed files;
committed files survive deletion of
their issue or comment so historical links remain useful. Downloads stream
through `/attachments/:id/:filename`; active formats download as files and all
responses use `nosniff`. Images can be previewed in the UI.

## Live updates

The `events.live` tRPC subscription (SSE via `httpSubscriptionLink`) and the
legacy `GET /api/events/stream` route share one server-side stream loop
(`src/server/events-route.ts`) of committed changes. The legacy
`/api/events/stream` route stays alongside `events.live` until its request
counter (`tracker_requests_total{route="events"}`) reaches zero across a
release (once external watchers such as `toolkit forum watch` migrate).
An `AFTER INSERT` trigger on `Event` publishes each audit row on the
`tracker_events` PostgreSQL channel. NOTIFY is delivered only when the writing
transaction commits, and in commit order, so a message never precedes the data
it names and a rolled-back mutation publishes nothing. The server holds one
dedicated `LISTEN` connection and fans messages out to connected browsers.

Each message is a JSON payload matching `LiveMessageSchema` from
`@shepherdjerred/tracker/contract` (yielded directly on `events.live`, and
wrapped in SSE `event: change` / `event: resync` frames on `/api/events/stream`):

- `change` carries `eventId`, `entityType`, `entityId`, `issueIdentifier`
  (null for catalog changes), `action`, `actorId`, `requestId` and
  `occurredAt`. Its SSE `id` is the `eventId`. It names what changed and omits
  the content; clients refetch what they show.
- `resync` means changes may have been missed and everything shown should be
  refetched. It is the first message on every connection, and is sent again
  after the `LISTEN` connection is replaced, after a notification that fails
  validation, and to a client more than 1000 messages behind. There is no
  replay and `Last-Event-ID` is ignored.

`requestId` equals the `x-request-id` response header of the mutation that
caused the change. The change can arrive before that response does, so a client
that needs to recognise its own changes sends a UUID of its choosing in the
`X-Tracker-Request-Id` request header (`CLIENT_REQUEST_ID_HEADER` in the
contract); the server uses it as the request ID and rejects a value that is not
a UUID with 400. Without the header the server generates the ID.

The legacy SSE route sets `retry: 3000` and writes a `: heartbeat` comment
every 8 seconds; `events.live` configures tRPC SSE pings every 8 seconds. Both
stay below `Bun.serve`'s default 10-second idle timeout so quiet streams stay
open.

`tracker-live-updates-enabled` defaults on. While it is off `events.live`
rejects with a `NOT_FOUND` subscription error and `/api/events/stream` returns
404, the server opens no `LISTEN` connection, and open streams end within one
heartbeat. `meta.bootstrap` reports the value as `liveUpdatesEnabled`.

### In the browser

The shell holds one `events.live` subscription open while `liveUpdatesEnabled`
is true (`src/client/live/`). Every tRPC HTTP request and attachment upload
sends a fresh `X-Tracker-Request-Id`; the tab remembers its last 500 IDs for
five minutes and skips changes they caused, because the mutation already
refetched what it touched. A payload that fails `LiveMessageSchema` is logged,
reported once in a toast, and handled as a resync.

Changes gather for 150 ms and are deduplicated per issue, then:

- a change to a cached issue (detail or any list row) fetches
  `issues.byIdentifier` once and writes it to every cached copy, and
  refetches that issue's history if it is shown;
- an issue created elsewhere refetches the shown lists once per batch, and
  its row carries `data-fresh` for two seconds;
- a deleted issue is dropped from the cache; a change with no
  `issueIdentifier` (labels, states, projects, teams) refetches
  `meta.bootstrap`, as does a change by an actor the workspace does not list;
- shown activity, actor and vote queries refetch once per batch.

A resync refetches shown queries whose data predates a cutoff. The resync
that opens a connection uses the moment it opened, since only older data can
have missed a change; on the page's first connection it also leaves data that
arrived in the two seconds before, or is still arriving, because the same page
load fetched it. Any later resync refetches everything shown.

The browser retries a dropped stream after the server's `retry`. A refused
stream (404 while the flag is off) is not retried: bootstrap is refetched, and
showing the tab again tries once more. A tab hidden for 60 s closes its
stream and reconnects when shown. The sidebar footer and the phone header show
"Live" or "Reconnecting…"; a polite status region announces only a lost or
restored stream. An issue changed elsewhere while open shows "Updated by
<actor> just now" in its header for five seconds. Text being typed in the
title, the description editor or a comment is never replaced; the new copy
lands underneath it.

`/healthz` reports process health; `/readyz` requires PostgreSQL; `/metrics`
exports bounded request counters, issue/actor gauges, connected event-stream
clients and delivered change messages. Structured errors
include a request ID, without logging request bodies or credentials.

## Imported history

Issues imported from the previous tracker keep their source identity in
`ImportMapping`, their original reference in `externalRef` and unsupported
source fields in `sourceMetadata`, which the issue view shows as imported
metadata. The API has no import endpoints.

## Verification

```sh
bunx turbo run build typecheck test lint --filter=@shepherdjerred/tracker
bun run --cwd packages/tracker test:e2e
```

Turbo runs the shared `generate` prerequisite once before build, typecheck,
lint, and tests. These tasks consume that client without regenerating it in
parallel. Run `bun run --cwd packages/tracker generate` before invoking package
scripts directly after a schema or dependency change; the Docker build runs
generation explicitly before building.

Vitest and Playwright start private PostgreSQL clusters and clone an isolated
database per suite. They never use a developer or production database. The
fixtures use an in-memory object store; the production adapter always uses S3.
Database checks cover concurrent numbering/votes, rollback, stale revisions,
search, board persistence, team constraints, actor requirements, write gates,
attachment retention and deletion history. Browser checks cover desktop and
mobile issue creation, comments, votes, attachments, search, themes, peeks and
board input, plus history and link behavior (`?peek=`, Back, modified clicks,
filter typing), keyboard navigation, document titles, and an axe scan of the
list, board, issue, toasts, palette, settings and the open pickers, context
menu, bulk bar and filter popover in both color schemes that fails on any
serious or critical violation. The controls suites cover inline row edits,
the searchable pickers, bulk edits with one Undo, the context menu and its
long press, grouping and collapsing, filter chips, the palette's nested
steps and the keyboard shortcuts. They also cover the client data
layer: optimistic edits and Undo, the deferred delete, drafts, and a
260-issue list that must stay windowed, page in on scroll and keep its scroll
position across Back and a reload. The image smoke checks the non-root runtime, Prisma engine and
served SPA/assets; PostgreSQL and S3 live acceptance are separate checks.
