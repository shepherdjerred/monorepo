import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { z } from "zod";
import { rootInstallWithoutHooks } from "#activities/bot-clone.ts";
import {
  isolatedRemediationCommandEnv,
  isSafeRelativeRepoPath,
} from "#activities/remediation/codex-pr-remediation-git.ts";
import {
  changedFilesInPaths,
  openSeasonRefreshPr,
  runCommand,
  writeGitAskpass,
} from "#activities/scout/scout-season-refresh-git.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";

const SCANNER_REPOSITORY = "model-version-scanner";
const SCANNER_URL = `https://github.com/shepherdjerred/${SCANNER_REPOSITORY}.git`;
export const SCANNER_REVISION = "3cba04a40e96be7b20016b2bbb5317f1d3653094";
const MONOREPO = "shepherdjerred/monorepo";
const CATALOG_FILE = "packages/llm-models/src/catalog.json";
const REVIEW_FILE = "model-version-scan-review.json";
const MAIN_BRANCH = "main";

const Revision = z.string().regex(/^[a-f0-9]{40}$/u);
const Finding = z.strictObject({
  kind: z.string().min(1),
  model: z.string().min(1),
  replacement: z.string().optional(),
  reason: z.string().min(1),
  source: z.string().optional(),
  path: z.string().optional(),
  line: z.number().int().positive().optional(),
});
const ScanReport = z.strictObject({
  schemaVersion: z.literal(1),
  revision: Revision,
  scannedFiles: z.number().int().positive(),
  findings: z.array(Finding),
  edits: z.array(
    z.strictObject({
      path: z.string(),
      before: z.string(),
      after: z.string(),
    }),
  ),
});
const ExistingPullRequests = z.array(
  z.object({ url: z.url(), state: z.enum(["CLOSED", "MERGED", "OPEN"]) }),
);
type ScanReport = z.infer<typeof ScanReport>;
type Finding = z.infer<typeof Finding>;

export type ModelVersionResult = {
  outcome: "clean" | "draft-created" | "proposal-exists";
  findings: number;
  scannedFiles: number;
  prUrl?: string;
};

export function validateVersionReport(
  raw: unknown,
  revision: string,
): ScanReport {
  const report = ScanReport.parse(raw);
  if (report.revision !== revision) {
    throw new Error(
      "Model version report revision does not match the checkout",
    );
  }
  const seen = new Set<string>();
  for (const { path, before, after } of report.edits) {
    if (
      before === after ||
      path === REVIEW_FILE ||
      path === "sandbox/archive" ||
      !isSafeRelativeRepoPath(path) ||
      path.includes("\\") ||
      path.split("/").some((segment) => segment === "" || segment === ".") ||
      path.startsWith("sandbox/archive/") ||
      seen.has(path)
    ) {
      throw new Error(
        "Model version report contains an invalid or duplicate edit",
      );
    }
    seen.add(path);
  }
  return report;
}

export function actionableVersionFindings(report: ScanReport): Finding[] {
  return report.findings.filter(
    ({ kind }) => kind !== "historical" && kind !== "pinned",
  );
}

/** Position and surrounding source changes do not invalidate an existing review. */
export function modelVersionProposalBranch(findings: Finding[]): string {
  const identity = findings.map(
    ({ kind, model, replacement, path, reason, source }) =>
      JSON.stringify([kind, model, replacement, path, reason, source]),
  );
  const digest = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([...new Set(identity)].sort()))
    .digest("hex");
  return `chore/model-version-scan-${digest.slice(0, 16)}`;
}

async function fetchScanner(
  tempDir: string,
  signal: AbortSignal,
): Promise<string> {
  const revision = Revision.parse(SCANNER_REVISION);
  const scannerDir = nodePath.join(tempDir, "scanner");
  await mkdir(scannerDir);
  const { token } = await createGitHubAppInstallationToken({
    repositories: [SCANNER_REPOSITORY],
    permissions: { contents: "read" },
  });
  const gitOptions = {
    cwd: scannerDir,
    signal,
    env: isolatedRemediationCommandEnv(),
  };
  await runCommand(["git", "init", "--quiet"], gitOptions);
  const askpass = await writeGitAskpass(tempDir);
  await runCommand(
    [
      "git",
      "-c",
      "credential.helper=",
      "fetch",
      "--depth=1",
      SCANNER_URL,
      revision,
    ],
    {
      ...gitOptions,
      env: {
        ...gitOptions.env,
        GH_TOKEN: token,
        GIT_ASKPASS: askpass,
        GIT_TERMINAL_PROMPT: "0",
      },
      redactOutput: true,
      operation: "pinned-scanner-fetch",
    },
  );
  await runCommand(
    ["git", "checkout", "--quiet", "--detach", "FETCH_HEAD"],
    gitOptions,
  );
  if (
    (await runCommand(["git", "rev-parse", "HEAD"], gitOptions)) !== revision
  ) {
    throw new Error(
      "Model version scanner checkout does not match its pinned revision",
    );
  }
  return scannerDir;
}

async function applyReportEdits(
  repoDir: string,
  edits: ScanReport["edits"],
  signal: AbortSignal,
): Promise<void> {
  const root = await realpath(repoDir);
  for (const edit of edits) {
    signal.throwIfAborted();
    const path = nodePath.join(root, edit.path);
    await runCommand(
      [
        "git",
        "--literal-pathspecs",
        "ls-files",
        "--error-unmatch",
        "--",
        edit.path,
      ],
      {
        cwd: root,
        signal,
      },
    );
    const file = await lstat(path);
    if (!file.isFile() || (await realpath(path)) !== path) {
      throw new Error(
        "Model version report attempted to edit a non-regular tracked file",
      );
    }
    if ((await Bun.file(path).text()) !== edit.before) {
      throw new Error(
        "Model version edit no longer matches its scanned source",
      );
    }
    await Bun.write(path, edit.after);
  }
}

function markdownText(value: string): string {
  return value
    .slice(0, 2048)
    .replaceAll(/[\r\n]/gu, " ")
    .replaceAll(
      /[&<>\u{60}\\[\]()!*_{}#|~]/gu,
      (char) => `&#${String(char.codePointAt(0))};`,
    );
}

export function modelVersionReviewEvidence(
  revision: string,
  findings: Finding[],
): string {
  const bounded = findings
    .slice(0, 100)
    .map((finding) =>
      Object.fromEntries(
        Object.entries(finding).map(([key, value]) => [
          key,
          typeof value === "string" ? value.slice(0, 512) : value,
        ]),
      ),
    );
  const serialize = () =>
    `${JSON.stringify(
      {
        revision,
        totalFindings: findings.length,
        exportedFindings: bounded.length,
        truncated:
          bounded.length !== findings.length ||
          findings.some((finding) =>
            Object.values(finding).some(
              (value) => typeof value === "string" && value.length > 512,
            ),
          ),
        findings: bounded,
      },
      null,
      2,
    )}\n`;
  let output = serialize();
  while (Buffer.byteLength(output) > 256 * 1024) {
    bounded.pop();
    output = serialize();
  }
  return output;
}

export function proposalBody(
  findings: Finding[],
  report: ScanReport,
  reviewFile: boolean,
  catalogChecked: boolean,
): string {
  const firstFindings = findings.slice(0, 40).map((finding) => {
    const location =
      finding.path === undefined
        ? ""
        : ` in ${finding.path}:${String(finding.line ?? 1)}`;
    const replacement =
      finding.replacement === undefined ? "" : ` → ${finding.replacement}`;
    return `- ${markdownText(`${finding.model}${replacement}${location} · ${finding.reason}`)}`;
  });
  return [
    "## Why",
    "",
    "The weekly model version scan found catalog or usage drift.",
    "",
    "## What",
    "",
    `Scanned ${String(report.scannedFiles)} tracked text files outside \`sandbox/archive/\` at \`${report.revision}\`.`,
    ...firstFindings,
    ...(reviewFile
      ? [
          `See \`${REVIEW_FILE}\` for bounded findings and any truncation metadata. Remove it from the draft before marking it ready.`,
        ]
      : []),
    "",
    "## Demo",
    "",
    `${String(report.edits.length)} files have verified model substitutions or catalog additions. The findings above include the old and candidate model IDs where available.`,
    "",
    "## Verification",
    "",
    "- Validated report revision, tracked edit paths, original file contents, and git diff whitespace.",
    ...(catalogChecked
      ? ["- Validated the updated catalog with the shared TypeScript schema."]
      : []),
    "- Affected package checks and Woodpecker CI are pending review.",
  ].join("\n");
}

export async function proposeModelVersions(
  signal: AbortSignal,
): Promise<ModelVersionResult> {
  const tempDir = await mkdtemp(
    nodePath.join(tmpdir(), "model-version-proposal-"),
  );
  try {
    const scannerDir = await fetchScanner(tempDir, signal);
    const repoDir = nodePath.join(tempDir, "monorepo");
    const env = isolatedRemediationCommandEnv();
    await runCommand(
      [
        "git",
        "clone",
        "--depth=1",
        "--branch",
        MAIN_BRANCH,
        `https://github.com/${MONOREPO}.git`,
        repoDir,
      ],
      { cwd: tempDir, env, signal },
    );
    const gitOptions = { cwd: repoDir, env, signal };
    const revision = await runCommand(["git", "rev-parse", "HEAD"], gitOptions);
    const output = await runCommand(
      [
        "bun",
        "--no-env-file",
        "--no-install",
        nodePath.join(scannerDir, "src/cli.ts"),
        "scan",
        "--repo",
        repoDir,
        "--format",
        "json",
      ],
      { cwd: scannerDir, env, signal },
    );
    const report = validateVersionReport(JSON.parse(output), revision);
    const findings = actionableVersionFindings(report);
    const summary = {
      findings: findings.length,
      scannedFiles: report.scannedFiles,
    };
    if (findings.length === 0 && report.edits.length === 0)
      return { ...summary, outcome: "clean" };
    if (findings.length === 0)
      throw new Error("Model version report proposed edits without evidence");

    const branch = modelVersionProposalBranch(findings);
    const { token: ghToken } = await createGitHubAppInstallationToken({
      repositories: ["monorepo"],
    });
    const existing = ExistingPullRequests.parse(
      JSON.parse(
        await runCommand(
          [
            "gh",
            "pr",
            "list",
            "--repo",
            MONOREPO,
            "--head",
            branch,
            "--state",
            "open",
            "--limit",
            "1",
            "--json",
            "url,state",
          ],
          {
            ...gitOptions,
            env: { ...env, GH_TOKEN: ghToken },
            redactOutput: true,
            operation: "model-version-pr-list",
          },
        ),
      ),
    )[0];
    if (existing?.state === "OPEN")
      return { ...summary, outcome: "proposal-exists", prUrl: existing.url };

    await applyReportEdits(repoDir, report.edits, signal);
    const paths = report.edits.map(({ path }) => path);
    const catalogChecked = paths.includes(CATALOG_FILE);
    if (catalogChecked) {
      await rootInstallWithoutHooks(repoDir, (command, options) =>
        runCommand(command, {
          cwd: options.cwd,
          signal,
          env: { ...env, ...options.env },
        }),
      );
      await runCommand(
        ["bunx", "--no-install", "oxfmt", "--write", CATALOG_FILE],
        gitOptions,
      );
      await runCommand(
        [
          "bun",
          "--no-env-file",
          "--no-install",
          "packages/llm-models/src/index.ts",
        ],
        gitOptions,
      );
    }
    const reviewFile = paths.length === 0 || findings.length > 40;
    if (reviewFile) {
      await writeFile(
        nodePath.join(repoDir, REVIEW_FILE),
        modelVersionReviewEvidence(revision, findings),
        {
          // This path exists only on draft branches. Refuse to overwrite a future tracked file.
          flag: "wx",
        },
      );
      paths.push(REVIEW_FILE);
    }
    await runCommand(["git", "diff", "--check"], gitOptions);
    const changed = await changedFilesInPaths(repoDir, []);
    if (
      changed.length !== paths.length ||
      changed.some((path) => !paths.includes(path))
    ) {
      throw new Error(
        "Model version proposal diff does not match its declared paths",
      );
    }
    const { prUrl } = await openSeasonRefreshPr({
      repoDir,
      tempDir,
      branch,
      title: "chore(llm-models): review model version updates",
      body: proposalBody(findings, report, reviewFile, catalogChecked),
      files: paths,
      ghToken,
      repoSlug: MONOREPO,
      mainBranch: MAIN_BRANCH,
      draft: true,
      signal,
    });
    return { ...summary, outcome: "draft-created", prUrl };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
