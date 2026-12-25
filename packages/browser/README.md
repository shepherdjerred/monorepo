# @shepherdjerred/browser

First-party browser automation daemon, Kubernetes service, and typed client
replacing PinchTab across macOS, Windows, Linux, and the homelab cluster.

## Architecture

- **2-tier Chromium pool (`patchright-core`):**
  - **Ephemeral context pool:** one shared Chrome for Testing process hosting
    isolated Playwright `BrowserContext`s (cookies, storage, viewport, theme) so
    10+ concurrent local agents do not multiply Chrome processes or collide on
    auth state.
  - **Persistent / stealth profiles:** lazy `launchPersistentContext` instances
    for named profiles (`streambot`, `subhd`, `storm-promotion-*`,
    `discord-smoke`, `public`), loading unpacked `uBlock Origin Lite` and `AntiCaptcha` from
    `extensions.json`.
- **Transport:** local workstations speak HTTP/tRPC over a mode-`0600` AF_UNIX
  socket (`@shepherdjerred/unix-socket-daemon`); Kubernetes runs Hono + tRPC
  plus a minimal REST shim (`/v1/*`) for Python callers (`bazarr/subhd.py`).
- **Token efficiency:** native Playwright `ariaSnapshot({ mode: "ai" })` refs
  (`e1..eN`), incremental `--diff` snapshots, scoping, and size caps.
- **Security:** origin-aware IDPI wrapping/scanning, per-client capability
  scopes, dedicated automation browser binary (never touches personal Chrome),
  and in-cluster `iptables` public-HTTPS egress firewall.

## Accessibility mode and checked actions

Promotion acts on signed-in accounts, so it needs stricter reads and actions
than the default ones. Other callers are unaffected unless they ask for them.

- `GET /v1/tabs/:id/snapshot?mode=accessibility[&selector=][&depth=]` lists
  Chrome's own accessibility tree, text nodes included, with exact depths.
  `GET /v1/tabs/:id/capture` pairs that tree with a screenshot of the same
  document and refuses (`pairing_broken`) if the page navigates in between.
- Refs (`e0`, `e1`, …) belong to one document. An element keeps its ref for as
  long as the document lives, and only refs from the latest snapshot resolve.
- After an accessibility read, or with `checked: true`, `submit`, `waitNav`, or
  the `focus` kind, an action runs at most once and like a person would: the
  pointer must really reach the element, and nothing falls back to a scripted
  click. A navigation the caller did not declare with `waitNav` or `submit` is
  an error (`navigation_changed`).
- Every error body has `error`, `code`, and `retryable`. `dispatched: false`
  means the page saw no press or key. A content-scan refusal is
  `idpi_blocked`.
- Passwords and one-time codes always appear as a fixed-width mask.

Frames that Chrome runs in another process, such as ads and embeds from another
site, are not read. Snapshots and captures count them in `omittedFrames`, for the
whole page even when the read is scoped. Treat a result as complete only when
that count is 0.

Accessibility reads get a stricter content scan than every other read:

- It gives the verdict PinchTab 0.15.2 gives in strict mode. `src/security/injection`
  ports the parts of [idpishield](https://github.com/pinchtab/idpishield) 0.1.4
  (Apache-2.0) that PinchTab turns on: text folding, HTML extraction, decoders,
  patterns, and the secret, gibberish, toxicity, and emotion signals.
- A page is refused whatever its origin and the configured scan mode. The
  scanner reads field values before they are masked, and its messages name rules,
  never page text. `idpiWarning` appears when any rule matched.
- A page is also refused when the scanner cannot finish it: more than 512 Ki
  characters, 10 seconds, or 512 nested HTML elements.

`test/injection-corpus.json` holds verdicts recorded from PinchTab's own guard, and
the port must match each one. Record new cases the same way; do not edit verdicts.

## Profiles

A profile is a Chrome user-data directory. The `temporal` scope may use only
`storm-promotion-*` and `storm-public-<uuid>`. The second kind is anonymous:
creation refuses an existing name, starting never brings a deleted one back, and
`DELETE /v1/profiles/:name` removes it once stopped. No scope can delete any
other profile. Anonymous profiles use HTTP/1.1, because Reddit answers a
logged-out HTTP/2 visit from this browser with a CAPTCHA.

When told to stop, the service closes every browser, which saves recent cookies
and unlocks the profiles. If it was killed instead, the next pod removes the
locks before it starts a browser.

To move a signed-in profile from another Chromium on Linux, stop that browser,
then copy its user-data directory without the `SingletonLock`,
`SingletonSocket`, and `SingletonCookie` links: they name the old host, and
Chrome will not start while they are there. Both browsers must use
`--password-store=basic`, which Patchright already passes. Persistent cookies,
`localStorage`, and IndexedDB survive; session cookies do not.

## Failure reports

When a page load, action, read, or script fails, the service saves a report: a
screenshot, the recent steps, failed requests, and errors that Chromium logged.
A caller can also report a page that loaded but is wrong, such as a human check,
with `POST /v1/tabs/:tabId/report`. Read reports in Hub at `/browsers`, or with
`toolkit browser reports list` and `view`.

- A failure marked `retryable` is saved only when the same step fails again in a
  row.
- Reports never hold typed text, script source, cookies, headers, or bodies.
  Addresses lose their query string. A page that shows a password or one-time
  code field gets no screenshot. Other screenshots can show private content.
- Patchright hides a page's own console output and script errors, so reports do
  not have them either.
- Saving never changes the failure the caller sees. A closing tab waits for its
  report, at most a few seconds.
- They are kept for 7 days, up to 200 reports and 200 MB, in `/data/reports` on
  the cluster and `~/.toolkit/browser/reports` on a device. A scope reads only its
  own; Hub reads all but cannot create one.
- `browser-failure-reports-enabled` turns saving off on the cluster at its next
  start.

## Browser binary

`toolkit browser setup` installs the Chromium that Patchright pins into
`~/.toolkit/browser/browsers`, and that copy is preferred over any other. A
device that has not run setup still starts from PinchTab's folder;
`toolkit browser doctor` says so. Run setup before deleting that folder.

On macOS, Chromium 156 (the pinned version) and Chrome 158 or later cannot read
each other's cookies under Patchright's mock keychain. A Mac profile that signed
in with PinchTab's newer Chrome must sign in again after setup. Linux profiles
are not affected.

## Commands

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/browser
```
