# Browser Feedback (`@shepherdjerred/browser-feedback`)

Chrome Manifest V3 extension for capturing screenshots, visual annotations,
clicked element context, and redacted console/network traces while browsing
first-party production and tailnet sites, submitting directly to Tracker
(`AI` team, `Triage` state) with SeaweedFS S3 attachments.

## Features

- **Right-click menu:** `Feedback` → `Text comment`, `Screenshot (page)`,
  `Screenshot (area)`, plus toolbar popup and `Alt+Shift+F` shortcut.
- **Area selection & visual annotations:** Drag-to-select crop with `Alt`-snap
  to hovered DOM elements, plus a Shadow DOM `<dialog>` annotation canvas with
  numbered click-pins (`1..N` synced to Markdown notes), arrows, boxes,
  freehand pen, inline text, destructive pixel-blur redaction, and undo/redo.
- **Retroactive passive traces (no Chrome debug banner):** Always-on ring
  buffers on declared first-party domains capturing `console.*`, uncaught
  errors, unhandled rejections, passive `chrome.webRequest` network timings,
  and sanitized failed `fetch`/`XHR` error snippets. Auth headers, cookies,
  tokens, and secret query parameters are scrubbed before preview or upload.
- **Direct Tracker integration:** Uploads `screenshot.png` and `trace.json` to
  Tracker's `POST /api/attachments` endpoint and commits them atomically in
  `issues.create` (`teamKey: "AI"`, `stateType: "triage"`, auto-routed
  `projectSlug` by hostname, `browser-feedback` label).
- **Offline resilience & local export:** Failed/off-tailnet submissions save as
  local drafts with one-click retry, and every capture can be exported locally
  (PNG + `trace.json` + Markdown copy) without reaching Tracker.

## Development

From the repository root:

```sh
bun install
bun run --cwd packages/browser-feedback build
```

Load `packages/browser-feedback/dist` via `chrome://extensions` →
**Developer mode** → **Load unpacked**. Run `bun run --cwd packages/browser-feedback dev`
to rebuild on save.

## Verification

```sh
bunx turbo run build typecheck lint --filter=@shepherdjerred/browser-feedback
bun --no-install --bun vitest --config ../../vitest.config.ts run packages/browser-feedback/src
bun run --cwd packages/browser-feedback test:browser
bun run --cwd packages/browser-feedback test:e2e
bun run --cwd packages/browser-feedback pack
```

## Chrome Web Store (Unlisted Listing)

- **Chrome Web Store Item ID:** `nbhfdofnpdoffngojckommmalemmicog`

Run `bun run --cwd packages/browser-feedback pack` to validate the built
manifest and produce `packages/browser-feedback/dist/browser-feedback-v<version>.zip`.

### Permission justifications

| Permission                  | Purpose                                                                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contextMenus`              | Adds the `Feedback → Text comment / Screenshot (page) / Screenshot (area)` right-click menu.                                                                                                                            |
| `activeTab`                 | Captures the visible viewport and opens the annotation overlay on user invocation on any tab.                                                                                                                           |
| `scripting`                 | Lazily injects the Shadow DOM annotation overlay into the active tab when invoked.                                                                                                                                      |
| `storage`                   | Persists extension settings, cached Tracker project catalog, recent issue links, and offline drafts.                                                                                                                    |
| `webRequest`                | Passively (read-only, non-blocking) records HTTP status and timing logs on declared first-party domains.                                                                                                                |
| `host_permissions`          | Scoped strictly to first-party domains (`*.ts-mc.net`, `*.sjer.red`, `*.scout-for-lol.com`, `*.glitter-boys.com`, `*.better-skill-capped.com`, `*.tailnet-1a49.ts.net`) for passive capture and Tracker API submission. |
| `optional_host_permissions` | Optional per-origin grant in Settings for additional user-chosen development/staging hosts.                                                                                                                             |

### Privacy & reviewer test notes

- **No remote code:** All JavaScript, CSS, and icons are bundled statically in
  the extension package (`minify: false` for readable review).
- **No third-party analytics or external data sharing:** Captured data stays
  in local browser storage or is sent solely to the user-configured private
  Tracker endpoint (`https://tracker.tailnet-1a49.ts.net` by default).
- **Reviewer testing without Tailscale access:** Open any supported page (for
  example `https://ts-mc.net` or `https://sjer.red`), right-click →
  **Feedback** → **Screenshot (area)**, drag to select a region, add numbered
  pins/arrows/blur redactions, expand the captured Console & Network logs, and
  click **Export locally** (downloads the annotated PNG and redacted
  `trace.json`, and copies Markdown) or **Save draft** (accessible from the
  toolbar popup). Tracker submission displays a clear offline status when the
  private tailnet endpoint is unreachable.
