# @shepherdjerred/iris-web

Web frontend for Iris V1, served by `@shepherdjerred/iris-daemon` on `jobs` (`https://jobs.tailnet-1a49.ts.net:8443`).

## Capabilities

- Pinned persistent **Home ("Iris")** stream with unread divider + individual **Topic** chats with send-anchor scrolling
- Progressive **Intelligent UI** inline widgets rendered via `@shepherdjerred/iris-ui` inside the CSP-isolated `/api/sandbox-worker.js` Web Worker
- Cross-tab Web Locks + BroadcastChannel SSE leader election with `Last-Event-ID` / `?afterSeq=N` resume and rAF-batched streaming state
- Never-disabled composer with Pending Queue (`Edit`, `Remove`, `⌘↵ Steer now`), IndexedDB draft persistence, `↑` last-message edit, and large-paste chips
- Live Approvals Drawer for `iris-cred` / `iris-send` broker requests and always-allow policy rules
- Editorial Light and Dark color system (`color-scheme: light dark`, `light-dark()`, tri-state System/Light/Dark override)
