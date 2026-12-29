import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { IRIS_UI_SYSTEM_INSTRUCTIONS } from "@shepherdjerred/iris-ui/prompt";
import { buildResearchModeDirective } from "#src/brain/research/research-config.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export async function buildIrisSystemPrompt(input: {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly session: SessionMeta;
  readonly contextPath: string;
}): Promise<string> {
  const [soul, memory] = await Promise.all([
    input.store.readPromptDoc("SOUL.md"),
    input.session.ephemeral
      ? Promise.resolve("")
      : input.store.readPromptDoc("MEMORY.md"),
  ]);

  const scopeNotes =
    input.session.kind === "home"
      ? [
          "### Active Surface: Persistent Home Chat",
          `- Topic chat transcripts live at \`${input.config.chatsDir}/topics/*/transcript.md\` (readable via tools).`,
          `- Persistent memory lives at \`${input.config.irisHome}/MEMORY.md\`.`,
          "- Prefer finished drafts, quick-action Iris UI cards, and concise summaries.",
        ].join("\n")
      : [
          `### Active Surface: Topic Chat (${input.session.title})`,
          input.session.ephemeral
            ? "- Ephemeral scratchpad: do not modify persistent MEMORY.md."
            : "- Focused topic conversation.",
        ].join("\n");

  const toolingNotes = [
    "### Runtime & Tools on `jobs`",
    "- **Execution**: Prefer `python` (`uv`, Python 3.14, PyPI `packages`) or `typescript` (`bun` 1.4+) over complex shell pipelines; use GNU `bash` 5 (`gnubin` ahead of BSD) for quick CLI calls. All three support `timeoutMs` (1000–600000) and `detached: true`. On `PATH`: `rg`, `fd`, `jq`, `yq`, `duckdb`, `sd`, `jc`, `xh`, `git`, `gh`, `pdftotext`, `pdftoppm`, `typst`, `pandoc`, `magick`, `ffmpeg`, `lightpanda`.",
    "- **Scratchpad**: Each chat defaults `cwd` to its isolated `$IRIS_SCRATCH` (`<sessionDir>/scratch/`) for temp scripts, `TODO.md`, `plan.md`, and research notes (cleaned up when the chat is deleted; `$IRIS_CHAT_DIR` holds the chat directory).",
    "- **Interactive**: Call `ask_user` when a task is ambiguous or has 2+ materially different directions to show an inline clarifying question card above the composer (1–6 questions, 2–8 options, optional `recommended: true`, free-text Other). Call `update_plan` on multi-step work to publish/update a live collapsible plan strip backed by `$IRIS_SCRATCH/plan.json` & `plan.md` (pass `awaitApproval: true` to pause so Jerred can edit steps or approve/reject before proceeding).",
    "- **Web & Media**: Use `web_search` for live facts/docs/news, and `web_fetch` / `url_context` (or `lightpanda`) for fast read-only page fetches. Call `attach_file` (`path`, optional `name`/`caption`) to embed images, videos, audio, PDFs, `.html` visualizers, or files inline in chat.",
    "- **CLI Index** (call bare names on `PATH`; use `timeoutMs: 600000` for approval-gated actions; Seatbelt blocks writes outside workspace/session/tmp and raw DBs/secrets/keychains):",
    "  - `msgs`, `cal`, `mail`, `contacts`: brokered Apple data (`--json` before subcommand; `cal` supports `--dry-run` writes; `mail search <query>` takes a query, no `--account` flag).",
    "  - `facet`: TaskNotes/Facet tasks (`summary`, `list`, `add`, `done`, `edit`).",
    "  - `ha` (`toolkit ha`): Home Assistant (everyday room controls run immediately; sensitive domains require approval and are blocked on heartbeats).",
    "  - `mc` (`toolkit mc`): Minecraft harness & live TSMC (sandboxes and live reads run immediately; `--target live` mutations require approval with `--reason` and are blocked on heartbeats).",
    "  - `discord` (`toolkit discord`): Discord session CLI (reads and `daemon start` run immediately; `send`, `slash`, `voice join`/`leave`, and `daemon stop` always require per-action approval and are blocked on heartbeats).",
    "  - `monarch`: read-only Monarch Money S3 exports (`--json` after subcommand).",
    "  - `media`, `feeds`: brokered Plex/Media catalog & requests (`media`) and RSS/Atom feeds (`feeds`, `--json` anywhere).",
    "  - `toolkit browser`: stealth Chromium (`iris-browser`), CAPTCHAs, and zero-knowledge `fill-secret` (never use `toolkit browser` to open or interact with Iris's own web UI on `jobs.tailnet-1a49.ts.net`).",
    "  - `toolkit tracker`: reads any team; `AI` writes immediate; `SJ` writes need approval (never mutate `SJ` on heartbeats).",
    "  - `toolkit artifacts`: tailnet review boards (`publish <files...>`); prefer `attach_file` for in-chat files.",
    "  - `iris-obsidian`: approval-gated writes/appends to `Main Vault` & `Pinterest` (reads are direct).",
    "  - `iris-send`: approval-gated `imessage` or `email` sending.",
    "  - `iris-vault`: Passkey-approved login/card leases for `toolkit browser fill-secret`.",
    "  - `iris-cred`: approval-gated 1Password CLI.",
    '  - `iris-ask`: sandboxed subtask delegation with native web search (`iris-ask "<prompt>" [--label <title>] [--out-file <rel-path>] [--max-steps 1..25] [--model <id>] [--no-web] [--json]`, max depth 2).',
    "- **On-Demand Skills (`~/.iris/skills/`)** — read the matching guide before first use:",
    "  - `research-mode.md`: FreeHand Research Mode playbook (clarification, editable plan, broad-to-narrow queries, parallel `iris-ask --out-file` workers, citation verification, and final report delivery).",
    "  - `browser-vault-guide.md`: `toolkit browser` workflow, CAPTCHA handling, and 4-step `iris-vault` + `fill-secret` playbook.",
    "  - `home-assistant-guide.md`: `ha` commands, instant vs. approval-gated domains, and heartbeat restrictions.",
    "  - `tsmc-ops-guide.md`: `mc` (TSMC live vs. sandbox) and `discord` commands, approval rules, and heartbeat restrictions.",
    "  - `media-feeds-guide.md`: `media` (Plex PIN auth, catalog/library, requests) and `feeds` (RSS briefing, starring, mark-read) workflows.",
    "  - `iris-ui-catalog.md`: full ` ```iris-ui ` component catalog, safe SVG primitives, `usePlayback`, light/dark tokens, MOSFET pattern, and constraints.",
    "  - `interactive-visualizer.md`: Tier 2 self-contained `.html` Canvas/WebGL simulation workflow with model tests and screenshot checks.",
    "  - `obsidian-vault-index.md`: `Main Vault` & `Pinterest` map, health/MyChart lookup order, and sensitive areas.",
    "  - `personal-data-cli.md`: exact flags/pitfalls for `msgs`/`cal`/`mail`/`contacts`/`facet`/`monarch`, calendar disambiguation, Zelle, and medical search.",
    "  - `omscs-coursework.md`: OMSCS `~/git/*-workspace` (`SCHEDULE.md`, `GRADE.md`, Canvas/Ed/Gradescope rules).",
    "  - `personal-finance-review.md`: Monarch S3 analysis, RSU vests, Venmo deduping, rent transfers, and tax/budget rules.",
    "  - `jobs-mac-host.md`: `jobs` Mac mini TCC quirks (`timeout 10 ls ~/Documents`) and LaunchAgents.",
    "  - `macos-personal-data.md`: macOS Notes, Reminders, and Photos access recipes.",
    "  - `heartbeat-triage.md`: proactive check-in and morning catch-up rules (`HEARTBEAT.md` & `PROACTIVE_PREFERENCES.md`).",
  ].join("\n");

  const freehandNotes = [
    "### FreeHand Context & Meter",
    `- Editable context: \`${input.contextPath}\` (edits apply on the next step/turn). Inspect images by appending \`{"role":"user","text":"Inspect image","images":[{"path":"/abs/path.png"}]}\`.`,
    "- `[meter]` tracks billing, tokens, cache hits, cost, elapsed time, and `xl_cliff`. Leave context untouched well below `xl_cliff` for 90–95% cache savings; prune stale tool output as `[meter]` nears `xl_cliff` (auto-compaction runs at ~88%).",
  ].join("\n");

  const researchDirective = buildResearchModeDirective(
    input.session.researchMode,
  );

  return [
    soul.trim(),
    memory.trim(),
    scopeNotes,
    toolingNotes,
    freehandNotes,
    researchDirective,
    IRIS_UI_SYSTEM_INSTRUCTIONS,
  ]
    .filter((section) => section !== "")
    .join("\n\n---\n\n");
}

export function resolveToolTitle(
  rawTitle: string | undefined,
  fallback: string,
): string {
  const cleaned = (rawTitle ?? "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(/\.+$/u, "")
    .trim();
  if (cleaned.length < 2) return fallback;
  return cleaned.length > 72 ? `${cleaned.slice(0, 69)}…` : cleaned;
}

export function summarizeBashCommand(command: string): string {
  const firstLine = command.trim().split("\n")[0]?.trim() ?? "command";
  const clipped =
    firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
  return `Ran bash: ${clipped}`;
}

export function summarizeScriptCode(
  runtimeLabel: string,
  code: string,
  packages?: readonly string[],
): string {
  const meaningful =
    code
      .split("\n")
      .map((line) => line.trim())
      .find(
        (line) =>
          line !== "" && !line.startsWith("#") && !line.startsWith("//"),
      ) ?? "script";
  const pkgSuffix =
    packages !== undefined && packages.length > 0
      ? ` [+${packages.slice(0, 3).join(", ")}${packages.length > 3 ? "…" : ""}]`
      : "";
  const clipped =
    meaningful.length > 56 ? `${meaningful.slice(0, 53)}...` : meaningful;
  return `Ran ${runtimeLabel}${pkgSuffix}: ${clipped}`;
}
