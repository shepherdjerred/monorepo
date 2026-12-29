import { z } from "zod";
import { ALLOWED_CDN_ORIGINS } from "#shared/contract.ts";

/** Bumped whenever the guide changes in a way an agent must re-read. */
export const GUIDE_VERSION = 7;

export const GUIDE_REFERENCES = [
  "publishing",
  "concepts",
  "review-loop",
  "sandbox",
  "workbooks",
] as const;
export const GuideReferenceSchema = z.enum(GUIDE_REFERENCES);
export type GuideReference = z.infer<typeof GuideReferenceSchema>;

export type GuideLimits = {
  maxFileBytes: number;
  maxVersionBytes: number;
  maxFiles: number;
  feedbackSettleSeconds: number;
  boardIdleDays: number;
  archiveGraceDays: number;
};

const MIB = 1024 * 1024;
const mib = (bytes: number) => `${String(Math.round(bytes / MIB))} MiB`;

function skill(limits: GuideLimits): string {
  return `---
name: artifacts
description: Show Jerred work and get feedback on it. Proactively publish plans, demos (screenshots, recordings, HTML previews, .cast), and 3–5 UI/UX options on one board, or any design, diagram, or report to review.
---

# Artifacts

Proactively publish plans, demos, and 3–5 UI/UX options as real files to a
review board, give Jerred the review URL, then wait for the comments he pins
to them.

1. Publish: \`toolkit artifacts publish <path...>\`. Give the printed review URL to Jerred first.
2. Wait, with exactly one command: \`toolkit artifacts wait\`. It prints comments as they arrive and exits.
3. Delegate each fix to a subagent. Publish a new version (\`--version-of <id>\`), answer with
   \`toolkit artifacts reply <thread> --body-file <file> --resolve\`, then \`toolkit artifacts wait\` again.

Read the references only when you need them:

- \`/agent/reference/publishing.md\`: flags, kinds, boards, versions, limits.
- \`/agent/reference/concepts.md\`: 3–5 labelled concepts side by side.
- \`/agent/reference/review-loop.md\`: wait, delivery, replies, resolving.
- \`/agent/reference/sandbox.md\`: what a published page may and may not do.
- \`/agent/reference/workbooks.md\`: editable workbooks, input requests, and embeds.

Limits: ${mib(limits.maxFileBytes)} per file, ${mib(limits.maxVersionBytes)} per version, ${String(limits.maxFiles)} files.
Boards expire ${String(limits.boardIdleDays)} days after their last activity, or ${String(limits.archiveGraceDays)} days after
archiving, unless kept. \`toolkit artifacts guide\` prints this guide.
`;
}

function publishing(limits: GuideLimits): string {
  return `# Publishing

\`\`\`
toolkit artifacts publish <path...> [--board <slug>] [--title T] [--note-file F]
    [--label A|B|C|D|E] [--viewport 1440x900] [--version-of <id>] [--json]
\`\`\`

- Publish the real file: the Markdown plan, the HTML page, the built site directory, the PDF,
  the MP4, the \`.cast\`, the \`.mmd\`. Do not paste content into a message instead.
- One path publishes one artifact. A directory publishes one site; its entry is \`index.html\`.
- A single-artifact publish prints a review URL (\`/a/<id>\`). Several artifacts or \`--board\` print a
  board URL (\`/b/<slug>\`). Give Jerred the URL first, before anything else.
- \`--board\` names the board (created when absent). Use one board per topic, not one per file.
- \`--version-of <id>\` publishes a new version of an existing artifact. Comments on older versions
  stay on those versions and show as "on v1".
- \`--note-file\` is a short markdown note shown with the version: what changed, what to look at.
- \`--viewport WxH\` fixes the size an HTML page is shown at. Set it for every UI concept.
- The kind follows the entry file: html, site, image, video, pdf, markdown (renders LessWrong-style
  editorial serif prose, GitHub \`> [!IMPORTANT]\` and \`:::\` admonitions, syntax-highlighted code,
  KaTeX math, interactive \`\`\`decision form blocks, and zoomable inline \`\`\`mermaid blocks),
  cast (\`.cast\`), mermaid (\`.mmd\`), or file (syntax-highlighted preview for text/source files
  <= 1 MiB, download otherwise).
- Re-running the same publish resends only the missing files.

## Visual Craft & Medium Selection

- Publish a CSV or .xlsx file directly for spreadsheet review. Switch sheets, sort by the fixed
  headers, and place comments on individual cells. Previews read stored values from files up to
  8 MiB, with additional limits on expanded workbooks.
- Use \`toolkit artifacts workbook create\` or \`import\` when the review needs editable cells or
  calculated formulas. See \`toolkit artifacts guide workbooks\`.
- Publish plans, RFCs, architecture specs, postmortems and reports as **Markdown** (which now
  typesets automatically in formal editorial serif with diagrams, callouts, math and syntax
  highlighting) or **Typst PDF** — never as dark-mode HTML card grids.
- Paste GitHub pull request, Tracker issue or Forum thread, and Errors issue or event URLs into
  Markdown plans to render them as inline links with entity icons. Use standard Markdown link
  labels when the surrounding sentence needs a specific title or description.
- Reserve HTML/site artifacts for genuine UI mockups, interactive prototypes and data dashboards.
- For Mermaid blocks, avoid bare semicolons (\`;\`) in \`sequenceDiagram\`, quote node labels
  containing parentheses or brackets (\`A["Label (info)"]\`), and verify the diagram compiles cleanly.

Limits: ${mib(limits.maxFileBytes)} per file, ${mib(limits.maxVersionBytes)} per version, ${String(limits.maxFiles)} files per version.
Paths must be relative, with no \`..\`, no backslashes and no leading underscore.
`;
}

function concepts(): string {
  return `# Concepts

For UI/UX work or when asked for options, proactively publish 3–5 genuinely distinct concepts to
one board, side by side. If Jerred asks for a specific number, publish that number.

- Publish them on one board with labels matching the count: \`--board <slug> --label A,B,C,D,E\`.
- Give every concept the same \`--viewport\` so they compare fairly (390x844 for mobile, 1440x900
  for desktop).
- Keep concepts different in kind, not in colour. Say in the note what each one bets on.
- Make each concept self-contained and viewable on its own: no shared state between them.
- Default HTML UI concepts to a clean, calm light editorial surface (unless dark mode is the
  explicit subject), a restrained neutral palette with at most 1–2 muted accents, real serif/sans/mono
  typography, and zero AI-slop clichés (no neon glowing borders, rainbow category stripes, emoji-pill
  badges, or dark dashboard card grids for text proposals).
- When Jerred picks one, stop branching and publish the next version of that one (\`--version-of <id>\`).
`;
}

function reviewLoop(limits: GuideLimits): string {
  return `# The review loop

\`\`\`
toolkit artifacts wait [--board <slug> | --artifact <id>] [--timeout 2h] [--json]
toolkit artifacts reply <thread> --body-file F [--resolve]
toolkit artifacts state <artifactId> [--json]
\`\`\`

- Hold exactly one \`toolkit artifacts wait\` at a time. It blocks until a comment arrives (including
  workbook input submissions and structured form submissions from HTML or Markdown), prints it
  with the thread, the version it was made on and the anchor, then exits 0.
- Use \`toolkit artifacts state <artifactId> --json\` at any time to read the reviewer's persisted
  draft or submitted form state as machine-readable JSON.
- A bare \`wait\` covers the artifacts you published from this host and worktree, so a resumed session
  in the same worktree receives feedback nobody has answered yet.
- A comment becomes deliverable ${String(limits.feedbackSettleSeconds)} seconds after Jerred writes it, so he can still edit it.
- A comment is delivered once. The next \`wait\` returns only newer comments.
- Exit codes: 0 comments, 2 usage, 4 the board or artifact is gone, 6 timeout. After a timeout,
  run \`wait\` again.
- For each comment, delegate the fix to a subagent and update the artifact. Use \`publish --version-of\`
  for uploaded documents and \`workbook apply\` for native workbooks. Then
  \`reply <thread> --body-file F --resolve\` saying what changed. Then \`wait\` again.
- Reply without \`--resolve\` to ask a question; Jerred's answer arrives through \`wait\`.
- Do not poll, loop or run several waiters.
`;
}

function workbooks(): string {
  return `# Workbooks

Create a native workbook from an empty sheet or import an existing CSV or XLSX.

\`\`\`bash
toolkit artifacts workbook create --title "Rollout estimates" --board rollout
toolkit artifacts workbook import estimates.xlsx --board rollout
toolkit artifacts workbook read ARTIFACT_ID --json
\`\`\`

The create and import commands print the review URL. Read resolves the latest revision by default.
Add \`--revision N\` to read an exact revision. JSON output includes sheet IDs, dimensions,
cell inputs and computed values, and open or submitted input requests.
To create from native JSON, pass a file containing the \`workbook\` value from this output to
\`workbook create\`.

## Revise and request input

Use the sheet ID and revision returned by read. Write an operations array to a file and apply it
to that exact revision. For example, this change sets a value at B2 and a formula at C2.

\`\`\`json
[{"op":"set-cells","sheetId":"11111111-1111-4111-8111-111111111111","cells":[{"row":2,"column":2,"input":5},{"row":2,"column":3,"input":"=B2*2"}]}]
\`\`\`

An input request defines the inclusive editable range and asks the reviewer a specific question.
For an input request covering B2:B8, use a JSON file with this shape.

\`\`\`json
{"range":{"sheetId":"11111111-1111-4111-8111-111111111111","startRow":2,"endRow":8,"startColumn":2,"endColumn":2},"prompt":"Fill in the approved estimates."}
\`\`\`

\`\`\`bash
toolkit artifacts workbook apply ARTIFACT_ID operations.json --expected-revision 1
toolkit artifacts workbook request-input ARTIFACT_ID request.json --expected-revision 2
toolkit artifacts wait --artifact ARTIFACT_ID
\`\`\`

Read the current revision again if the revision changed. To retry a write after a lost response,
pass the same \`--idempotency-key UUID\` used on the first attempt and keep its inputs identical.
The reviewer can comment anywhere and edit the requested cells. When they submit the saved revision,
Artifacts creates a feedback comment. Use the revision in the submission to read the exact cells
they sent, then reply to the thread.

## Embed or export a revision

\`\`\`bash
toolkit artifacts workbook embed ARTIFACT_ID --sheet Sheet1 --range A1:D8 --label "Estimates"
toolkit artifacts workbook export ARTIFACT_ID estimates.xlsx --revision 2
toolkit artifacts workbook export ARTIFACT_ID estimates.csv --sheet Sheet1 --revision 2
\`\`\`

Paste the generated \`::workbook[...]\` directive on its own line in a Markdown plan. The default
\`latest\` follows the workbook and permits review edits within active requests. Add \`--revision N\`
for a read-only snapshot. The workbook remains a separate artifact and can be opened from the embed.
Export writes to a new path. CSV exports one sheet. XLSX can preserve the complete workbook.
`;
}

function sandbox(): string {
  return `# Sandbox rules

Published pages run in a sandboxed frame on a separate origin. The frame has an opaque origin and
a strict Content-Security-Policy.

- Use relative URLs only: \`./app.js\`, \`assets/logo.png\`. An absolute path such as \`/assets/app.js\`
  fails, and so does any other origin except the allowed CDNs below.
- Use hash routing only (\`#/page\`). A \`pushState\` to another path breaks relative loads and reloads
  as a 404. Multi-page sites with relative links are fine.
- No \`localStorage\`, \`sessionStorage\`, \`indexedDB\`, cookies or service workers: they throw or do nothing.
  To persist reviewer selections across reloads and new versions, use the built-in stateful form API:
  - **Zero-JS HTML forms:** add \`data-artifacts-state\` to any \`<form>\` (with optional
    \`data-artifacts-summary="..."\`). Named \`<input>\`, \`<select>\` and \`<textarea>\` fields auto-hydrate
    on load, autosave debounced patches to PostgreSQL (64 KiB cap, depth <= 8), and turn form submit
    into a host-confirmed submission comment that wakes \`toolkit artifacts wait\`.
  - **JS bridge API:** \`window.artifacts.state\` exposes \`get()\`, \`set(obj)\`, \`patch(partial)\`,
    \`onChange((data, meta) => ...)\`, and \`submit({ summary })\` over the host's opaque-origin
    \`MessagePort\`.
  - **Markdown decision blocks:** inside Markdown artifacts, author a fenced \`\`\`decision block
    (JSON or clean YAML subset) to render native interactive controls sharing the same persisted
    state and Submit bar. Fenced \`\`\`decision blocks in \`.md\`/\`.markdown\` files are validated
    strictly on publish (unknown keys or malformed blocks fail upload with HTTP 400).

    Exact schema (strict — no unknown keys):
    - Top-level: \`id\` (optional string, <= 80 chars), \`title\` (optional string), \`description\`
      (optional string), \`fields\` (required non-empty array, 1–50 items).
    - \`fields[]\`:
      - \`name\` (required string matching \`^[\\w.-]{1,80}$\`, unique within block, no reserved prototype keys)
      - \`label\` (required non-empty string)
      - \`type\` (optional: \`radio\` | \`checkbox\` | \`select\` | \`text\` | \`textarea\` | \`number\` | \`date\`, default \`text\`)
      - \`required\` (optional boolean; sets \`required\`/\`aria-required\` and renders a \`*\` indicator)
      - \`options\` (optional array of up to 50 strings or \`{ value, label, description? }\` objects)
      - \`placeholder\` (optional string)
      - \`hint\` (optional string)
      - \`default\` (optional string, number, boolean, or string array)

    Minimal valid YAML example:

    \`\`\`\`markdown
    \`\`\`decision
    id: rollout-gate
    title: Rollout Decision
    description: Pick how to proceed.
    fields:
      - name: action
        label: Action
        type: radio
        required: true
        options:
          - value: proceed
            label: Proceed
            description: Ship to production
          - value: hold
            label: Hold
      - name: notes
        label: Notes
        type: textarea
        placeholder: Optional rationale
        hint: Included in the submitted review comment.
        default: ""
    \`\`\`
    \`\`\`\`
- \`alert\`, \`confirm\` and \`prompt\` do nothing. Do not open popups, submit forms to external URLs or navigate away.
- The only network is the artifact's own files (\`fetch('./data.json')\`). No other origin, no WebSocket,
  no beacons.
- Bundle images, fonts and scripts into the artifact, or load them from the allowed CDNs: scripts,
  styles and fonts only from ${ALLOWED_CDN_ORIGINS.join(", ")}.
- Mermaid diagrams are rendered by the service from \`.mmd\` files and from fenced \`\`\`mermaid
  blocks inside Markdown documents; publish the source.
- Markdown is shown as text and rendered by the viewer (including inline Mermaid blocks), so raw
  HTML in it does nothing.
`;
}

/** The guide documents, rendered from the live limits and the CSP's CDN list. */
export function renderGuide(
  limits: GuideLimits,
): Record<"SKILL" | GuideReference, string> {
  return {
    SKILL: skill(limits),
    publishing: publishing(limits),
    concepts: concepts(),
    "review-loop": reviewLoop(limits),
    sandbox: sandbox(),
    workbooks: workbooks(),
  };
}

export function guideIndex(limits: GuideLimits) {
  return {
    guideVersion: GUIDE_VERSION,
    files: [
      "/agent/SKILL.md",
      ...GUIDE_REFERENCES.map((name) => `/agent/reference/${name}.md`),
    ],
    limits: {
      maxFileBytes: limits.maxFileBytes,
      maxVersionBytes: limits.maxVersionBytes,
      maxFiles: limits.maxFiles,
    },
    allowedCdns: [...ALLOWED_CDN_ORIGINS],
  };
}
