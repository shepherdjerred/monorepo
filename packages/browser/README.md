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

## Strict content scan

`guardAccessibilityText` is the content scan for pages that promotion reads
while signed in. It is stricter than the default scan. No route uses it yet; it
is for accessibility snapshots.

- It gives the verdict PinchTab 0.15.2 gives in strict mode. `src/security/injection`
  ports the parts of [idpishield](https://github.com/pinchtab/idpishield) 0.1.4
  (Apache-2.0) that PinchTab turns on: text folding, HTML extraction, decoders,
  patterns, and the secret, gibberish, toxicity, and emotion signals.
- A page is refused whatever its origin and the configured scan mode. Messages
  name rules, never page text.
- A page is also refused when the scanner cannot finish it: more than 512 Ki
  characters, 10 seconds, or 512 nested HTML elements.

`test/injection-corpus.json` holds verdicts recorded from PinchTab's own guard, and
the port must match each one. Record new cases the same way; do not edit verdicts.

## Profiles

A profile is a Chrome user-data directory. The `temporal` scope may use only
`storm-promotion-*` and `storm-public-<uuid>`. The second kind is anonymous:
creation refuses an existing name, starting never brings a deleted one back, and
`DELETE /v1/profiles/:name` removes it once stopped. No scope can delete any
other profile.

To move a signed-in profile from another Chromium on Linux, stop that browser,
then copy its user-data directory without the `SingletonLock`,
`SingletonSocket`, and `SingletonCookie` links: they name the old host, and
Chrome will not start while they are there. Both browsers must use
`--password-store=basic`, which Patchright already passes. Persistent cookies,
`localStorage`, and IndexedDB survive; session cookies do not.

## Browser binary

`toolkit browser setup` installs the Chromium that Patchright pins into
`~/.toolkit/browser/browsers`, and that copy is preferred over any other. A
device that has not run setup still starts from PinchTab's folder;
`toolkit browser doctor` says so. Run setup before deleting that folder.

On macOS, Chromium 156 (the pinned version) and Chrome 158 or later cannot read
each other's cookies under Patchright's mock keychain. A Mac profile that signed
in with PinchTab's newer Chrome must sign in again after setup. Linux profiles
are not affected.

## REST errors

Every REST error body has `error`, `code`, and `retryable`; `code` is stable.

## Commands

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/browser
```
