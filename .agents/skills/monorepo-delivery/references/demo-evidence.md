# Demo evidence by surface

Capture `before` from `main` first (before editing, from a `main` worktree, or
`git stash`) with the same route, viewport, and input as `after`.

- **Existing UI / page / layout:** `| Before | After |` table of screenshots
  (`toolkit screenshot <package> [route]` or an isolated session with
  `toolkit browser screenshot --tab <id> -o <file>`, revoked when done), plus a
  short `.webm` (`toolkit browser session create --record-video`, then
  `toolkit browser record save`) when an interaction, sheet, form, or
  transition changed.
- **New UI / responsive / static site / report:** key states (populated,
  empty, error/edge; desktop + mobile when layout matters) or a
  self-contained `.html` file / static directory (`index.html` at root).
- **CLI / TUI / script:** asciinema `.cast`
  (`asciinema rec --headless --window-size 120x32 --idle-time-limit 2 --return --command '<cmd>' demo.cast`)
  or concise before/after terminal output.
- **Backend / API / data / Temporal / homelab:** concrete observable output —
  before/after payload/event diff, `duckdb -markdown` query table, `uplot`
  chart, GitHub `mermaid` / `mmdc` diagram of changed flow/state/topology,
  `cdk8s`/`tofu`/SQL plan diff excerpt, or a short `.cast`. Never skip `Demo`
  because no frontend file changed; only purely mechanical chores write
  `None — <reason>`.
- **Other surfaces:** matching rendered asset or Discord acceptance message.

## Privacy (public.sjer.red)

`toolkit pr asset` publishes to world-readable `public.sjer.red`. Never upload
live personal-data screenshots, recordings, or payloads (`iris`, `monarch`,
`finance`, `mailbox` — real chats, emails, finances, contacts, or health info).
Capture public PR demos against fixture mode or synthetic data, and publish live
personal captures only to tailnet-only `toolkit artifacts`.
