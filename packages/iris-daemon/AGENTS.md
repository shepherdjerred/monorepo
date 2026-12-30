# Iris daemon constraints

`shepherdjerred/monorepo` is **public**; keep personal data, private skills,
and host-specific configuration out of public Git.

- **Two-layer skills:** Neutral built-in skills live in `assets/skills/` and
  deploy with `--delete` to `~/.iris/app/skills/`. Private personal skills stay
  strictly on-host in `~/.iris/skills/` (never committed, never overwritten by
  `deploy:jobs`; local overrides built-in on collision).
- **Prompts & memory:** `assets/prompts/SOUL.md` is a minimal neutral starter
  (`--ignore-existing`). Live `SOUL.md`, `MEMORY.md`, `HEARTBEAT.md`, and
  `PROACTIVE_PREFERENCES.md` stay strictly on-host in `~/.iris/`.
- **Runtime discovery:** Resolve Obsidian vaults (`IRIS_OBSIDIAN_VAULTS` or
  `obsidian.json`) and heartbeat watch dirs (`IRIS_HEARTBEAT_WATCH_DIRS`) at
  runtime — never hardcode personal vault names, employer paths, phone numbers,
  or local user paths.
- **Tests & PR demos:** Use synthetic fixtures only (`@example.com`, `555`
  numbers, generic vaults/IDs). Never upload live `jobs` captures to
  `public.sjer.red`; publish live verification only to tailnet `toolkit artifacts`.
