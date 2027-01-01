# @shepherdjerred/iris-web

Web frontend for Iris V1, served by `@shepherdjerred/iris-daemon` on `jobs` (`https://jobs.tailnet-1a49.ts.net:8443`).

## Capabilities

- Pinned persistent **Home ("Iris")** stream with unread divider + individual **Topic** chats with send-anchor scrolling
- Progressive **Intelligent UI** inline widgets rendered via `@shepherdjerred/iris-ui` inside the CSP-isolated `/api/sandbox-worker.js` Web Worker
- Cross-tab Web Locks + BroadcastChannel SSE leader election with `Last-Event-ID` / `?afterSeq=N` resume and rAF-batched streaming state
- Never-disabled composer with Pending Queue (`Edit`, `Remove`, `⌘↵ Steer now`), IndexedDB draft persistence, `↑` last-message edit, and large-paste chips
- One approval card per task, confirmed with a passkey in the page, and a list of everything you allowed with a way to turn it off
- Editorial Light and Dark color system (`color-scheme: light dark`, `light-dark()`, tri-state System/Light/Dark override)

## Iris for iPhone

The top-level page detects the Iris WebKit message handler. The app validates
the frame and exact origin before handling a version 1 message. On iPhone the
app owns haptics, downloads and notifications. Iris keeps network status
updates active but skips service worker registration and web push controls.
The app can't ask for a passkey, so **Approve in Safari** opens the Vault's
`/task/:id`, which sends Safari to the same request in Iris. Choose how long to
allow it there. Browser and installed PWA behavior stay independent of the
native installation.

After attaching its `iris:navigate` listener the shell sends `ready`. A warm
notification tap uses the existing chat router. A cold approval uses
`?irisApproval=1` once, then replaces that history entry. Browsers follow that
address too. Returning to the
foreground refreshes session and approval data, including shares sent while
the app was suspended.
