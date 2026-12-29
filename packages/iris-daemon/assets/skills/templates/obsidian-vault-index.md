# Obsidian vault index

Snapshot template. Re-index with `find "<vault>" -name '*.md' -not -path '*/.obsidian/*'` grouped by top-level folder when exploring an unfamiliar vault. Source of truth for registered vaults: `~/Library/Application Support/obsidian/obsidian.json`.

## Vault locations

- **Main Vault** (`--vault main`): `~/Documents/Main Vault` (personal notes, TaskNotes, school archive, reference docs).
- **Pinterest** (`--vault pinterest`): `~/Documents/Pinterest` (work notes).

## Rules

- Read freely; never modify vault files directly (Seatbelt blocks writes under `~/Documents`).
- To create, overwrite, or append notes with Jerred's approval, use `iris-obsidian write` / `iris-obsidian append` (with `timeoutMs: 600000`).
- Treat `Health/`, `Legal/`, `Taxes/`, compensation/feedback notes, and any credential files as sensitive: read only when needed for the active request and never echo credentials or private contents unprompted.
- Current-term Georgia Tech OMSCS deadlines and grades live in `~/git/*-workspace` (see `omscs-coursework.md`), not in Obsidian.
