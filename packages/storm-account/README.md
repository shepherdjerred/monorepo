# Storm Account

Storm Account serves Minecraft player settings on the web. It builds a React
client and a Bun server with independent public and internal listeners.
SQLite stores accounts and their linked identities, one-time nonces, session
token hashes, the latest game snapshot, and the queue of requested changes.

## Run locally

From the workspace root, run `bun install --frozen-lockfile` and
`bun run --cwd packages/storm-account build`, then run
`bun run --cwd packages/storm-account start` with the bootstrap below. Use
synthetic credentials and a separate SQLite path for local testing.

| Bootstrap                                                                   | Purpose                                                                                                                                                          |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STORM_ACCOUNT_PUBLIC_ORIGIN`                                               | The exact browser origin, with no trailing slash. Mutations and sign-out require this origin.                                                                    |
| `STORM_ACCOUNT_LOGIN_HMAC_KEY`                                              | A 32-byte HMAC-SHA256 key encoded as unpadded Base64url. Share it with the issuing Minecraft plugin.                                                             |
| `STORM_ACCOUNT_INTERNAL_TOKEN`                                              | The internal bearer token shared with the Minecraft plugin.                                                                                                      |
| `STORM_ACCOUNT_DATABASE_PATH`                                               | Writable database path. The image default is `/var/lib/storm-account/account.sqlite`.                                                                            |
| `STORM_ACCOUNT_CLIENT_ROOT`                                                 | Directory of the built client. Defaults to `dist/client` beside the bundled server; the image sets `/usr/share/storm-account/client`.                            |
| `STORM_ACCOUNT_DISCORD_CLIENT_SECRET`                                       | Optional. The Discord application's client secret. Discord sign-in fails without it.                                                                             |
| `STORM_ACCOUNT_FORUM_PASS_KEY`                                              | Optional. At least 32 characters, the same as the forum's `STORM_FORUM_ACCOUNT_PASS_KEY`. Forum sign-in does not exist without it.                               |
| `STORM_ACCOUNT_FORUM_CLIENT_SECRET`                                         | Optional. At least 32 characters, the same as the forum's `STORM_FORUM_ACCOUNT_CLIENT_SECRET`. Without it, nobody can sign in to the forum with a Storm account. |
| `STORM_ACCOUNT_FORUM_ORIGIN`                                                | The forum's exact origin, with no trailing slash. Defaults to `https://ts-mc.net`.                                                                               |
| `HOST`, `PORT`, `STORM_ACCOUNT_INTERNAL_PORT`, `STORM_ACCOUNT_METRICS_PORT` | Bind host and distinct public, internal, and metrics ports. Defaults are `0.0.0.0`, `7424`, `7425`, and `9464`.                                                  |
| `FEATURE_FLAGS_MODE`, `FLAGS_URL`, `FLAGS_DEPLOYMENT`                       | Managed Flags bootstrap. The hosted service uses `FEATURE_FLAGS_MODE=flags` and `FLAGS_DEPLOYMENT=storm/prod`.                                                   |

Use TLS for the hosted public origin and expose only the public port through
ingress. Keep the internal listener cluster-only in addition to its bearer
check, and keep the dedicated metrics listener (`GET /metrics` and
`GET /healthz`) cluster-only for Prometheus scraping so `/metrics` is never
exposed on the public port. Deploy one replica on the persistent SQLite volume.
All listeners expose `GET /healthz`. The `storm-account-enabled` flag can close
the website while the internal listener continues to synchronize settings and
drain requests.

## Two clients

The site is being redesigned, so the build holds two pages:

- `index.html` and `src/client` are the current site.
- `next.html` and `src/next` are the redesigned one, with the shared Storm
  header, seasonal theme and sidebar from `storm-theme`. People get it while
  `storm-account-redesign-enabled` is on.

`src/web` holds what both use. `src/client` is deleted once the redesigned site
is live.

The server writes "Sign in as X?" and the code pages itself, in the look the flag
asks for. The redesigned frame is `page.html`. These pages load no script, because
an address can hold a sign-in link that still works. The server therefore applies
the saved appearance from its cookie, and the stylesheet holds every theme.

- The first colours and scenery go in a stylesheet at build time, because the
  Content Security Policy refuses inline styles and scripts.
- Someone's choice of appearance starts from the one they made on the forum and
  is then kept on this site. The forum accepts it from its other sites only.
- `bun run test:browser` opens the redesigned pages in Chromium with made-up
  answers from the server.

### Saving settings

One Save sends every change in a single `saveSettings` call. The server answers
for each setting, so a refused one does not stop the others. If saving itself
breaks, nothing is saved. The page then reads the settings until Minecraft has
answered.

Minecraft holds some changes until the player joins, and does not say that it is
doing so. The page therefore goes by time: after 10 seconds without an answer it
adds that the change applies at the next join if the player is offline. Only an
answer from Minecraft makes a change "Saved".

## Accounts

An account holds at most one Minecraft player, one Discord user and one forum
user, and each of those belongs to at most one account. Unique keys in the
database enforce both rules. People sign in from Minecraft, or with Discord once
its flag is on. The store operations for linking, unlinking and merging are in
[`accounts.ts`](src/server/accounts.ts), and the steps before them in
[`pending.ts`](src/server/pending.ts).

- **Proofs.** A proof shows that someone controls an identity now: the identity, a
  nonce, and when it was issued and expires. The store refuses one that is used,
  expired or longer than ten minutes. The caller must check where it came from,
  and that this browser asked for it to do this action.
- **Link, unlink and merge** need a live session and a new proof of an identity
  already on its account, so a stolen session cannot change who the account
  belongs to. Link and merge also need a proof of what they add. A refusal leaves
  every proof unused for the next step.
- **A forum proof is weaker.** On an account that also holds Minecraft or Discord
  it can only remove the forum user itself. Otherwise someone who took over a
  forum user could add their own Discord and then remove the player with it.
  Removing it needs no session, so nobody else on the account can prevent that.
- **Sign-in** finds the identity's account or creates one. A session belongs to
  the account and records the identity that started it. Minecraft and Discord
  sessions last 30 days and forum sessions 12 hours.
- **Link** refuses an identity that another account holds, and a second identity
  of a kind the account already has.
- **Unlink** refuses to remove the last identity that can sign in.
- **Merge** moves everything from the proven identity's account to the session's
  account. It refuses if both hold the same kind of identity, since choosing one
  would silently unlink the other.
- **Link, unlink and merge end every session** on the accounts involved, and refuse
  proofs issued up to that second. After a link or merge each would open the
  larger account. Before an unlink, whoever added the removed identity may have
  signed in another way too, or kept a link. The caller gets a replacement with
  the same end time, and must set its cookie. It gets none if it signed in with
  the identity it removed.
- **Ending an identity's sessions**, for example after a forum ban, ends those from
  before a given time and refuses its proofs issued up to one. Take the second from
  the issuer's clock, not this server's.
- **`identity_events`** records each link, unlink and merge, never tokens. An ID
  is erased from it at the first write 90 days after the identity was unlinked,
  or sooner with `eraseUnlinked`. Triggers refuse every other change. Backups
  keep an erased ID until they expire.

Discord user IDs are private. No endpoint returns them, and none may start to.
Discord usernames follow the same rule, with one exception: the owner of the
account may see the one linked to it, to recognize a stranger's. Neither is
logged.

**After restoring a backup, empty `account_sessions` and `sessions` before you
start the service.** The backup holds sessions that have since been signed out,
unlinked or ended by a ban, and they would work again. `sessions` matters for a
backup from before accounts, because the migration carries its rows over.
Everyone must sign in again. Links and unlinks made since the backup are also
lost.

Schema changes are ordered steps in [`migrations.ts`](src/server/migrations.ts),
applied in one transaction at startup and counted by `PRAGMA user_version`. An
image refuses a database newer than it knows, so **a release that adds a step
cannot be rolled back to the image before it.** Ship each step in a release that
does not use it yet. The release that does can then be rolled back to that one.
The longest allowed sessions are fixed in the schema, so raising one in `auth.ts`
needs a new step. The old `sessions` table stays in place and empty.

## Sign-in from Minecraft

`GET /login?t=` signs in with a link from the game. Two checks stop another
ts-mc.net site from moving someone to a different account:

- It refuses a request the browser marks as anything but a page, such as an
  image. The link stays usable. A browser too old to send `Sec-Fetch-Dest` is let
  through.
- If the browser is signed in to another account, it shows both players' names
  and asks first. The answer is a POST from this origin, and only that uses the
  link up. The session it replaces ends. That page loads no script, so analytics
  cannot send away the link in its address.

## One-time codes

Players on Bedrock Edition cannot open a link from chat. For them the game trades
its signed link for a code of nine characters, such as `H7K-3QX-9WM`. Typing it at
`/code` does what a sign-in link does, and at `/connect/code` what a connect link
does. The code is in [`codes.ts`](src/server/codes/codes.ts).

- **A code is a link.** The player, the kind and the expiry come from the verified
  link, which may last five minutes at most, and both share one nonce. Using
  either one ends the other.
- **Always asked.** A code only leads to "Sign in as X?". The answer is a POST from
  this site with a secret from the `__Host-storm-code` cookie, never the code. "Do
  not sign in" cancels the code.
- **One answer.** Wrong, expired, used and wrong-kind codes look the same and all
  count as tries. Without a change started in this browser, a connect code is
  refused before it is looked at.
- **In memory only.** A restart cancels every code, which is why there can only be
  one replica. The memory holds a keyed hash of the code with the player, kind,
  nonce and times. The nonce is recorded as used in the database before anything
  acts on it.
- **At most 40 of each kind at a time**, twice the 20 players who fit on the
  server, so neither kind can use up the other's room. Beyond that the game gets
  `codes_full`. Nobody's code is pushed out.
- **Limits on tries.** Each network has the limits from the table below, counted
  apart from Discord. A network over its limit is refused before its code is
  looked at, even if it is right. When everyone together passes ten tries a
  second, each IPv4 address or IPv6 /48 gets three tries in five minutes. That
  ends by itself, seconds after the flood does.
- **How long a guess takes to hit**, on average with 40 live codes: about 63 years
  at ten guesses a second, and about 230 days at a thousand. The slow-down
  remembers 10,000 networks, so someone who moves through more IPv6 /48s than that
  gets past it. Those rates need an attack that never stops, and the alert fires
  long before.
- `StormAccountCodeGuessing` warns about more than 250 wrong codes in ten minutes,
  which takes more than one network.

**To turn codes off**, choose by what else may stop. No switch stops only codes:

| Flag                                       | Stops                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| `the-storm-web-settings-enabled`           | New sign-in links and codes. The game also cancels the codes given out. |
| `storm-account-connected-accounts-enabled` | Connect links and codes, and Discord sign-in.                           |
| `storm-account-enabled`                    | The whole website, so every link and code.                              |

The service reads its own two flags whenever a code is used, so codes already
given out stop too. It cannot read the first one, which belongs to the game. If
the game is down, or to be sure, cancel every code by restarting the service. That
leaves people signed in.

## Discord sign-in

`storm-account-connected-accounts-enabled` turns it on. While it is off, its
callback route and procedure answer exactly like names that do not exist, and
sessions that began with Discord are refused. **They are not ended**: each one
works again when the flag is back on, unless it expired or was ended meanwhile.
Sessions that began in Minecraft keep working, so turn `storm-account-enabled`
off to stop everyone. Register
`<public origin>/login/discord/callback` on the Discord application.

1. The page calls `startDiscordSignIn`, a POST that must come from this origin,
   and sends the browser to the address it returns.
2. That call sets `__Host-storm-attempt`: a signed cookie holding the intent, an
   expiry ten minutes away and a random secret. **Nothing is stored**, so starting
   many sign-ins cannot fill the database.
3. Discord returns to the callback. The cookie must be signed, current, and match
   `state`. The state is then recorded as used in `login_nonces`, before anything
   slow, so it works once. The state and the PKCE verifier are hashes of the
   cookie's secret, so the address bar reveals neither.
4. The server trades the code for a token, reads the user ID and username, and
   forgets the token. It asks for the `identify` scope only.
5. It starts a session and ends the one this browser had. **It never links**: the
   intent is in the signed cookie, never in the address.

**After an incident with Discord sign-in**, end its sessions before turning the
flag back on, or they all work again:

1. Turn `storm-account-connected-accounts-enabled` off, and wait a minute for the
   server to see it.
2. Run this. It prints how many sessions it ended, and leaves the ones that began
   in Minecraft alone:

   ```sh
   kubectl exec -n storm-account deploy/storm-account -- \
     storm-account --end-discord-sessions
   ```

3. Run it again just before turning the flag back on. A sign-in that was already
   in progress can finish after the first run.

Run it only inside the running pod, as above. Another image could be a different
version, and opening the database would change it to match.

It does not disconnect anyone's Discord. Someone who connected theirs to another
player's account can sign in to it again once the flag is on.

**When first turning the flag on**, one person must sign in with their real
Discord in a browser: on a local copy, or straight after the flag goes on, which
is for everyone, and off again if it fails. The callback refuses an answer without
`iss=https://discord.com`, and only a real sign-in shows that Discord sends it.
If it does not, everyone gets `login=failed`.

- The signing key is random for each process, so there is no key to manage. A
  restart ends sign-ins in progress, and those people start again.
- Discord does not say when it checked someone. The proof counts from the start
  of the attempt, so ending someone's sessions also refuses attempts begun before.
- A callback can only lead to `/settings`, with `login=expired`, `cancelled`,
  `failed` or `busy` if it did not work.
- Two limits decide who is sent on to Discord. The rest get `login=busy`, and can
  reload to continue. Each network has its own, from the table. Everyone together
  may try 30 times at once, then once a second, so a flood from several IPv6 /48s
  or many IPv4 addresses can still make others wait. A refused try counts against
  nobody.

  | Network                | At once | Then one every |
  | ---------------------- | ------- | -------------- |
  | IPv4 address, IPv6 /64 | 10      | 10 seconds     |
  | IPv6 /56               | 15      | 8 seconds      |
  | IPv6 /48               | 20      | 4 seconds      |

- The address comes from `CF-Connecting-IP`. **Only
  Cloudflare may be able to set that header**: keep the public port reachable only
  through its tunnel and the tailnet. Requests without it share one limit.
  Addresses stay in memory and are never logged.
- Errors name the step that failed, never what Discord sent. A refused code is not
  reported, because anyone can cause one.

## Forum sign-in

`storm-account-forum-sign-in-enabled` turns it on. It also needs
`storm-account-connected-accounts-enabled` and the pass key. Without any one of
them, its callback and procedures answer like names that do not exist, and
sessions that began with the forum are refused. The code is in
[`forum.ts`](src/server/trips/forum.ts).

1. The page calls `forum.startSignIn`, a POST from this origin, and sends the
   browser to `<forum>/storm-account-pass/?state=`. The attempt is the same signed
   cookie as for Discord, and names the forum: neither callback accepts the
   other's.
2. The forum asks a guest to sign in, and returns to `/login/forum/callback?pass=`
   with a pass that lasts a minute: `<payload>.<signature>`, HMAC-SHA256 with the
   text of the key. It names the issuer, audience, purpose, state, nonce, forum
   user, username and times. An unknown claim is refused.
3. The server checks the pass, then that its state is this browser's. Only then
   does it record the state and the nonce as used. A pass from elsewhere therefore
   writes nothing and does not cancel a real trip.
4. It redirects to an address without the pass. A sign-in starts a session of at
   most 12 hours and never links.

- **The pages** offer it only when `data-connections` on the page names the forum,
  which the server writes while all of the above is on. Signed out, people can sign
  in with the forum or remove a link that someone else made. On `/accounts` they can
  connect or remove a forum user.
- `forum.startLink` and `forum.startUnlink` open a change, and `forum.prove` adds
  the forum user to it. The rest is as in the next section.
- **Removing a forum user without a session.** Someone with a stolen forum login can
  add their own Discord user to an account that holds only the forum user. The
  owner's forum proof is then too weak to remove it, and the other person can
  sign everyone out again and again. So `forum.startRemoval` gets a new pass just
  for this. The proof waits in the signed cookie `__Host-storm-forum-removal`
  until the person confirms at `/accounts?connect=forum-removal`. No sign-out or
  account change interrupts it. It ends only sessions that began with the forum,
  and never shows what else is on the account. A cutoff the forum itself asked
  for, such as for a ban, still refuses it, and so does the forum user leaving
  that account. The code is in
  [`forum-removal.ts`](src/server/trips/forum-removal.ts).
- **After a removal the browser goes on to the forum**, to
  `<forum>/storm-sign-out-others/`, because a thief's open forum session would
  survive it. The address carries nothing, and the forum acts only on the member who
  is logged in there. Whoever is affected should remove the link first, end those
  sessions next, and then change the forum password.
- **The forum ends sessions here** with `POST /login/forum/ended`, after a ban, a
  new password, a rejected, disabled or locked member, a deletion or merge, or
  "sign out other browsers". It is one form field, `report`, signed like the pass
  but for its own purpose. It names the forum user, the reason and `through`, when
  it happened on the forum's clock. The code is in
  [`forum-ended.ts`](src/server/trips/forum-ended.ts), and both sides test against
  [`forum-ended.vectors.json`](src/server/trips/forum-ended.vectors.json).
  - It ends only sessions that began with that forum user less than a minute after
    `through` or earlier, since a pass lasts a minute. It refuses trips from up to
    `through`. The link, the account and its other sessions stay: a forum ban does
    not ban anyone from Minecraft or Discord sign-in.
  - It also cancels a removal under way, except for `signed_out`. Someone with a
    stolen forum login could otherwise keep the owner from removing the forum user.
  - 204 means done, also for a repeat or an unknown forum user. 400 means invalid,
    and 429 too many for that forum user and reason. Nothing is logged. The
    request metrics count each status.
  - The forum repeats it until it gets a 204, at least every ten minutes for 13
    hours. A session can therefore outlive a ban by about a minute, or longer while
    this site is down. A pass given while the forum is still saving the change can
    also get through, and its session lasts at most 12 hours.
  - While forum sign-in is off this answers 404. Sessions it would have ended are
    refused then, but would work again once it is on. So run
    `--end-forum-sessions` before turning it back on.
  - **Switch it off here first.** If only the forum's side is off, sessions that
    began with the forum keep working here, and a ban no longer ends them. If the
    forum's side went off first, run `--end-forum-sessions` at once.
  - If the forum's clock is behind, forum sign-in is refused for about that long
    after "sign out everywhere" here. That is accepted.
- **The username** is what the member chose, so it is untrusted: at most 50
  characters, without invisible ones or piled-up marks. The page shows it on a
  line of its own beside the forum user's number. A name with nothing to see leads
  to `connect=forum-name`, and nothing happens. It is shown only
  while the forum user is being proven, and is not kept.
- **Limits.** Each network may finish ten trips at once and one more every ten
  seconds, apart from Discord's limit. There is none for everyone together.
- After an incident, `storm-account --end-forum-sessions` works like the Discord
  command above.
- **Where a pass can still be recorded.** This server logs no addresses, and its
  metrics use a fixed list of routes. Cloudflare and its tunnel see the full
  address and could record it. The forum's own web server logs the state but not
  the pass. A recorded pass is useless: it works once, within a minute, and only in
  the browser with the cookie.

## Signing in to the forum with a Storm account

The same flags and pass key turn this on, and it also needs
`STORM_ACCOUNT_FORUM_CLIENT_SECRET`. Without any of them no `/oauth` route exists.
It is OAuth2 for one client, `storm-forum`, and one return address,
`<forum>/connected_account.php`. The code is in [`oauth/`](src/server/oauth).

1. `GET /oauth/authorize` shows which account this browser is signed in to and
   asks. The answer is a form post from this origin, about the account that was
   shown. Only this page's form may also lead to the forum. A wrong client or
   address gets a page and never a redirect.
2. `POST /oauth/token` takes the client secret and the code. A code works once,
   and a second use ends the token it gave. PKCE (S256) is optional, and checked
   when it is used.
3. `GET /oauth/userinfo` gives `sub`, `username` (the player's name, or null) and
   `forum_user_id` (a number, or null). Never anything from Discord.
4. `POST /oauth/forum-link` is the forum's own report that an account's `sub` now
   belongs to a forum user, signed like the pass but for its own purpose. It gets
   204, also when repeated, 400 if invalid, 409 if refused and 429 if there are too
   many for that `sub`. The forum sends it before every sign-in with a link and
   signs in only on a 204, so an old answer it kept cannot outlive the link. While
   this site is down, members sign in there with their forum password.

- **`sub` stands for the account on the forum.** It is random, and kept in
  `forum_subjects`. Any unlink or merge deletes it, and the next sign-in makes a
  new one. The forum would otherwise still sign in the member it knew by the old
  one, because `forum_user_id` is null after an unlink.
- **An account's first forum user needs a new proof** with Minecraft or Discord,
  as every other way to sign in does. Otherwise a stolen session could add someone
  else's forum user, who could then sign in to the account. The page opens the same
  change as `forum.startLink` does, so `/connect` in the game proves it. Having
  just signed in is not enough. "Continue" uses the proof up and gives this browser
  a new session token, so a stolen copy of the old one stops working. The forum may then
  report one link for that `sub`, within thirty minutes of asking for `userinfo`, and
  only while that session lasts. Without that a report is refused as `not-proven`. A trip that
  began before the old forum user left has no proof, so its token stops working.
  A token gives only one `sub`, so it cannot serve a second link.
- **A new link ends the account's other sessions** and refuses its older links and
  proofs, as connecting Discord does. They could otherwise continue to the forum as
  that member.
- **A session that began with the forum is refused**, so a forum login alone never
  starts another one. The forum gives no pass to a session from here either.
- **Codes and tokens** last a minute, are hashed in memory, and end with the
  session they came from. An account has one at a time, and a new code ends the
  last, so nobody can push out everyone else's. A restart cancels them. That relies on one replica.
- **A report never moves or merges anyone.** It only links a forum user that no
  account holds to an account that has none. It counts as
  `storm_account_forum_links_total`, and a refusal is logged by reason, without IDs.
- **`/accounts/forum/remove`** is where the forum sends members who want their
  forum user off a Storm account.
- **To try both halves together**, run `bun run build:client` and then
  `bun scripts/local-forum-run.ts` with the two shared secrets in the environment.
  It has made-up players and keeps nothing.

## Connecting sign-in methods

The same flag controls this. All of it is under `connections` in
[`rpc.ts`](src/server/rpc.ts), and every change is a POST from this origin.

1. **Start.** `startLink` or `startUnlink` opens a change for ten minutes. It
   belongs to this session, and to this browser through `__Host-storm-change`. A
   stolen session cannot join a change its owner began.
2. **Prove.** A change needs a new proof of a method already on the account, and
   a link also needs one of the new method. `proveWithDiscord` proves a Discord
   user. A **connect link** from the game, `GET /connect?t=`, proves a player.
3. **Look.** `pending` lists what is still needed. After that it gives a preview:
   `link`, `merge`, `unlink` or `kind-conflict`, with the methods on both sides.
   Only what was just proven has its name. Everything else is by kind, because
   whoever holds a shared connect link sees this too.
4. **Confirm.** `confirm` takes the preview's `id` and does exactly that. If a
   proof or either account changed since, it answers `changed` and does nothing.

- **Signing in and proving never mix.** A sign-in link is refused as a proof, and
  a connect link never signs anyone in. A Discord sign-in never adds a proof, and
  a Discord proof never changes who is signed in.
- **A proof stays put.** Until it expires, only the same identity can replace it.
  Proving someone else leads to `connect=different`, and the person must start
  again. `/connect` also refuses requests that the browser marks as anything but a
  page, without using the link up.
- **A shared connect link can still pull its player into someone else's account.**
  The game's warning and notice are what protect them. They can undo it: sign in
  from Minecraft and unlink the Discord user, which also signs the other person
  out.
- **Two accounts merge only if they share no kind of method.** Unlink one first
  otherwise.
- **The forum is not enough** for an account that also has Minecraft or Discord,
  except to remove the forum user. Proving it anyway leads to `connect=forum`.
- **`list`** gives an account's methods, never the Discord ID. The username is
  there only for a session that began with Discord, or while this browser's open
  change holds a proof of that Discord user. Otherwise `name` is null. `startedWithDiscord` is true when this very sign-in
  created the account, so the page can say which Discord user it used.
- **Signed out by a change.** `list` answers `ended: "linked"`, `"unlinked"` or
  `"merged"` to a browser whose session a change ended, so the page can say why.
  Only the holder of that old cookie can ask.
- **`recent`** gives the last ten changes to the account and to those merged into
  it, from `identity_events`: what was done, to which kind of method, and when. It
  never says which Discord user.
- **`signOutEverywhere`** ends every session on the account and refuses links and
  sign-ins begun before it. It needs no new proof: the owner can sign in again,
  and nothing is disconnected.
- **Minecraft is how a player gets an account back**, so only a session that began
  there signs out everything. One that began with Discord ends the sessions that
  did not begin with Minecraft and refuses their older sign-ins. It leaves
  Minecraft's sessions, links and changes under way alone. Otherwise someone
  whose Discord a player was tricked into connecting could sign the player out
  again and again, before they finish removing it. An account without a player has
  nothing to protect, so there it ends everything.
- **A session that began with the forum** ends only others from there, for the
  same reason, unless the account has nothing else.
- Those refused sign-ins are rows in `identity_cutoffs` with the kind
  `discord:sign-in` or `forum:sign-in`. A row with the plain kind also refuses
  proofs for changes. `forum:removal` refuses removals without a session.
- **The page is `/accounts`**, in `src/next/accounts`. It walks through the steps
  above and says what confirming would do before it offers the button. It exists only while this flag and
  `storm-account-redesign-enabled` are both on. The results above then go there
  instead of `/settings`. The server writes the ways to sign in that work into
  the page as `data-connections`, so Discord is not offered without its secret.

## Production image

The image holds one executable, compiled ahead of time with
`bun build --compile --aot`, and the built client. It has no Bun, shell tooling
or `node_modules`. `bun run build` still writes plain JavaScript for local use,
because an executable only runs on the platform that built it.

- `storm-account --smoke` starts all three listeners with synthetic credentials
  and an in-memory database, probes them, and exits. The image build runs it.
- Stack traces name the source file and line without a source map. Breakpoints
  do not work in the executable; run the source to debug.
- The JSON imported by the server is embedded at build time. Code that finds a
  file through `import.meta` sees a path inside the executable, so pass real
  directories through the bootstrap instead.

## Minecraft integration

The language-neutral [v1 schema](contracts/web-settings-v1.schema.json)
describes the payloads. Regenerate it with `bun run generate` from this
workspace after updating the executable validators.

- For `GET /login?t=`, encode the UTF-8 JSON for `LoginClaims` as unpadded
  Base64url. Sign those encoded ASCII bytes with HMAC-SHA256. Append a period
  and the unpadded Base64url signature. The [test vector](../the-storm/contracts/storm-account-login-vector.json)
  provides a synthetic key and exact output. Time fields use Unix seconds.
  Issue a random nonce and give the link at most ten minutes. Successful
  consumption creates a host-scoped, 30-day session and redirects to `/settings`.
- A connect link is `/connect?t=`, encoded and signed the same way, with
  `"purpose": "connect"` added to the claims (`ConnectClaims`). Issue it only from
  its own command. Tell the player that it connects another sign-in to their
  account and must not be shared.
- `POST /internal/v1/codes` with a `CodeRequest`, the part of a sign-in or connect
  link after `t=`, returns a `CodeReply`. Give that link five minutes at most. It
  returns 400 `invalid_link`, 409 `codes_off`, 429 `too_many_requests` (a player
  may ask five times at once, then once every 30 seconds) or 503 `codes_full`.
  Never log the request or the reply. Before the code, tell the player which kind
  it is and that anyone they tell it to can get into their account.
- `DELETE /internal/v1/codes` cancels every code and returns 204. Call it when the
  game's own flag for web settings goes off.
- `GET /internal/v1/notices` returns a `NoticeBatch` of at most 50, oldest first:
  a sign-in method was added to or removed from a player's account. Continue a
  full page with `after=<last notice UUID>`. **Fetch every page before you
  acknowledge any notice.** Acknowledging deletes it, and `after` with a deleted
  notice returns 404; start again without `after` then. Tell the player when they
  are online, then call `POST /internal/v1/notices/{id}/ack`, which always returns 204. A
  notice waits 90 days. `kind` is `minecraft` when the player themselves was
  removed, and it never says which Discord or forum user.
- `PUT /internal/v1/players/{uuid}/settings` accepts a `Snapshot` and returns 204. A refused snapshot returns 400 with a `reason` that names the field or setting, never its value. Player IDs can be Floodgate IDs, which are not RFC 4122 UUIDs. Each entry has an authoritative available value or a player-readable
  unavailability reason. Send only `web: true` keys from the player-settings
  catalog. A missing key is unavailable. Send the full current snapshot on join
  and after changes, in order per player.
- `GET /internal/v1/changes?wait=30` returns a `ChangeBatch` with at most 50
  changes. `wait` accepts whole seconds from 0 to 30 and defaults to 0. Polling
  leaves changes pending. The oldest pending edit for each player and key is
  eligible first. Continue a full page with `wait=0&after=<last change UUID>`
  to reach independent edits even when older ones must wait. The cursor remains
  valid after acknowledgement. A malformed cursor returns 400. An unknown
  cursor returns 404 and the client can restart the scan. Restart without
  `after` when a page has fewer than 50 edits to pick up newly eligible writes.
  Apply each absolute value through its normal setting binding,
  and treat an already matching value as applied. A dropped connection can
  deliver the same request again.
- `POST /internal/v1/changes/{id}/ack` accepts an `Acknowledgement`. Respond
  with the authoritative value for an applied edit or a player-readable reason
  for a rejected edit. The endpoint returns 204 for success and exact retries,
  404 for an unknown ID, and 409 if the ID already has a different result.
  Acknowledging an older edit leaves any newer pending edit intact.
