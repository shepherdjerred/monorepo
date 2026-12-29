import path from "node:path";
import { loadUpdatesCatalog } from "./schema.ts";

export type AuditCommit = {
  sha: string;
  date: string;
  subject: string;
  files: string[];
};

export type AuditReport = {
  since: string;
  commitCount: number;
  changedPluginModules: string[];
  changedStormPackages: string[];
  docsUpdated: {
    websiteDocs: string[];
    inGameBooks: string[];
    commandCatalogs: string[];
    tipsFileTouched: boolean;
  };
  mailSignals: string[];
  crossSystemSignals: string[];
  systemEffectSignals: string[];
  newMediaAssets: string[];
  warnings: string[];
};

const STORM_PATHS = [
  "packages/the-storm",
  "packages/ts-mc-docs",
  "packages/storm-stats",
  "packages/storm-account",
  "packages/storm-forum",
  "packages/storm-livemap",
  "packages/storm-brain",
  "packages/homelab/src/cdk8s/src/resources/argo-applications/games/minecraft-tsmc.ts",
  "packages/homelab/src/cdk8s/src/misc/minecraft",
];

const CROSS_SYSTEM_MODULES = new Set([
  "creative",
  "arena",
  "snd",
  "discord",
  "voice",
  "stats",
]);

const CROSS_SYSTEM_PACKAGES = new Set([
  "storm-stats",
  "storm-account",
  "storm-forum",
  "storm-livemap",
  "storm-brain",
]);

const MEDIA_EXT_RE = /\.(?:png|jpe?g|webp|gif|mp4|webm)$/i;
const COMMAND_CATALOG_RE = /\/src\/main\/resources\/commands\/[^/]+\.yml$/;
const MAIL_MODULE_RE = /economy|towns|shops|tracks|spells|returning/;
const CROSS_FILE_RE = /geyser|floodgate|viaversion|voicechat|bedrock/i;

type Accumulator = {
  modules: Set<string>;
  packages: Set<string>;
  websiteDocs: Set<string>;
  inGameBooks: Set<string>;
  commandCatalogs: Set<string>;
  tipsFileTouched: boolean;
  mailSignals: Set<string>;
  crossSystemSignals: Set<string>;
  systemEffectSignals: Set<string>;
  newMediaAssets: Set<string>;
};

function isInGameBookFile(file: string): boolean {
  return (
    file.startsWith("packages/the-storm/") &&
    (file.includes("/guides/") ||
      file.includes("field-guides.yml") ||
      file.includes("welcome") ||
      file.includes("rules"))
  );
}

function isSystemEffectFile(file: string): boolean {
  return (
    file.startsWith("packages/homelab/") ||
    file.includes("bukkit.json") ||
    file.includes("spigot.json") ||
    file.includes("paper-") ||
    file.includes("plugins.json") ||
    file.includes("/db/migration/")
  );
}

function isMediaAssetFile(file: string): boolean {
  return (
    MEDIA_EXT_RE.test(file) &&
    (file.startsWith("packages/ts-mc-docs/public/") ||
      file.startsWith("packages/the-storm/changelogs/"))
  );
}

function classifyDocs(file: string, acc: Accumulator): void {
  if (file.startsWith("packages/ts-mc-docs/src/content/docs/")) {
    acc.websiteDocs.add(file);
  }
  if (isInGameBookFile(file)) acc.inGameBooks.add(file);
  if (COMMAND_CATALOG_RE.test(file)) acc.commandCatalogs.add(file);
  if (
    file === "packages/the-storm/server/owned/plugins/TheStorm/messages.yml"
  ) {
    acc.tipsFileTouched = true;
  }
}

function classifySignals(
  entry: { label: string; file: string; mod: string; pkg: string },
  acc: Accumulator,
): void {
  const { label, file, mod, pkg } = entry;
  if (file.includes("/db/migration/") || MAIL_MODULE_RE.test(mod)) {
    acc.mailSignals.add(label);
  }
  if (
    CROSS_FILE_RE.test(file) ||
    CROSS_SYSTEM_MODULES.has(mod) ||
    CROSS_SYSTEM_PACKAGES.has(pkg)
  ) {
    acc.crossSystemSignals.add(label);
  }
  if (isSystemEffectFile(file)) acc.systemEffectSignals.add(label);
  if (isMediaAssetFile(file)) acc.newMediaAssets.add(file);
}

function classifyFile(
  commit: AuditCommit,
  file: string,
  acc: Accumulator,
): void {
  const mod = /^packages\/the-storm\/plugin\/modules\/([^/]+)\//.exec(
    file,
  )?.[1];
  const pkg = /^packages\/([^/]+)\//.exec(file)?.[1];
  if (mod !== undefined) acc.modules.add(mod);
  if (pkg !== undefined) acc.packages.add(pkg);
  classifyDocs(file, acc);
  classifySignals(
    {
      label: `${commit.sha} ${commit.subject}`,
      file,
      mod: mod ?? "",
      pkg: pkg ?? "",
    },
    acc,
  );
}

function buildWarnings(acc: Accumulator, commitCount: number): string[] {
  const warnings: string[] = [];
  if (acc.modules.size > 0 && acc.websiteDocs.size === 0) {
    warnings.push(
      `Gameplay modules changed (${[...acc.modules].toSorted().join(", ")}) with no updates under packages/ts-mc-docs/src/content/docs/. Verify whether website docs need an update.`,
    );
  }
  if (
    !acc.tipsFileTouched &&
    acc.modules.size > 0 &&
    acc.inGameBooks.size === 0
  ) {
    warnings.push(
      "Gameplay modules changed with no updates to in-game books/guides (field-guides.yml) or messages.yml tips. Verify whether in-game guides or tips need an update.",
    );
  }
  if (acc.mailSignals.size > 0) {
    warnings.push(
      `Detected ${String(acc.mailSignals.size)} commit(s) touching migrations, economy, towns, shops, tracks, or spells — check whether affected players need targeted /mail staff or a general update letter.`,
    );
  }
  if (commitCount > 0 && acc.newMediaAssets.size === 0) {
    warnings.push(
      "No new screenshots/videos detected in this window — capture at least one screenshot or demo clip (or add an explicit mediaWaiver) before publishing.",
    );
  }
  return warnings;
}

export function analyzeAuditCommits(
  since: string,
  commits: readonly AuditCommit[],
): AuditReport {
  const acc: Accumulator = {
    modules: new Set(),
    packages: new Set(),
    websiteDocs: new Set(),
    inGameBooks: new Set(),
    commandCatalogs: new Set(),
    tipsFileTouched: false,
    mailSignals: new Set(),
    crossSystemSignals: new Set(),
    systemEffectSignals: new Set(),
    newMediaAssets: new Set(),
  };

  for (const commit of commits) {
    for (const file of commit.files) {
      classifyFile(commit, file, acc);
    }
  }

  return {
    since,
    commitCount: commits.length,
    changedPluginModules: [...acc.modules].toSorted(),
    changedStormPackages: [...acc.packages].toSorted(),
    docsUpdated: {
      websiteDocs: [...acc.websiteDocs].toSorted(),
      inGameBooks: [...acc.inGameBooks].toSorted(),
      commandCatalogs: [...acc.commandCatalogs].toSorted(),
      tipsFileTouched: acc.tipsFileTouched,
    },
    mailSignals: [...acc.mailSignals],
    crossSystemSignals: [...acc.crossSystemSignals],
    systemEffectSignals: [...acc.systemEffectSignals],
    newMediaAssets: [...acc.newMediaAssets].toSorted(),
    warnings: buildWarnings(acc, commits.length),
  };
}

function readGitCommits(since: string): AuditCommit[] {
  const repoRoot = path.resolve(import.meta.dir, "../../../..");
  const proc = Bun.spawnSync(
    [
      "git",
      "log",
      `--since=${since}`,
      "--format=COMMIT\t%h\t%cI\t%s",
      "--name-only",
      "--",
      ...STORM_PATHS,
    ],
    { cwd: repoRoot, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (proc.exitCode !== 0) {
    throw new Error(
      `git log failed: ${new TextDecoder().decode(proc.stderr).trim()}`,
    );
  }
  const text = new TextDecoder().decode(proc.stdout);
  const commits: AuditCommit[] = [];
  let current: AuditCommit | undefined;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (line.startsWith("COMMIT\t")) {
      const [, sha = "", date = "", ...subjectParts] = line.split("\t");
      current = {
        sha,
        date,
        subject: subjectParts.join("\t"),
        files: [],
      };
      commits.push(current);
    } else if (current !== undefined) {
      current.files.push(line);
    }
  }
  return commits;
}

function formatReport(report: AuditReport): string {
  const lines: string[] = [
    `=== The Storm Weekly Release Audit (since ${report.since}) ===`,
    `Commits: ${String(report.commitCount)}`,
    `Plugin modules: ${report.changedPluginModules.join(", ") || "none"}`,
    `Storm packages: ${report.changedStormPackages.join(", ") || "none"}`,
    "",
    "1. Docs, in-game books & tips:",
    `   - Website docs touched: ${String(report.docsUpdated.websiteDocs.length)}`,
    `   - In-game books/guides touched: ${String(report.docsUpdated.inGameBooks.length)}`,
    `   - Command catalogs touched: ${String(report.docsUpdated.commandCatalogs.length)}`,
    `   - messages.yml tips touched: ${report.docsUpdated.tipsFileTouched ? "yes" : "no"}`,
    "",
    `2. Affected-player mail signals (${String(report.mailSignals.length)}):`,
    ...report.mailSignals.slice(0, 10).map((line) => `   - ${line}`),
    "",
    `3. Cross-system / cross-plugin signals (${String(report.crossSystemSignals.length)}):`,
    ...report.crossSystemSignals.slice(0, 10).map((line) => `   - ${line}`),
    "",
    `4. System effects / infra signals (${String(report.systemEffectSignals.length)}):`,
    ...report.systemEffectSignals.slice(0, 10).map((line) => `   - ${line}`),
    "",
    `5. Media assets added (${String(report.newMediaAssets.length)}):`,
    ...report.newMediaAssets.map((asset) => `   - ${asset}`),
  ];
  if (report.warnings.length > 0) {
    lines.push("", "Warnings:");
    for (const warning of report.warnings) {
      lines.push(`   ! ${warning}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function runAuditCli(args: readonly string[]): Promise<void> {
  const sinceIndex = args.indexOf("--since");
  let since =
    sinceIndex !== -1 && args[sinceIndex + 1] !== undefined
      ? args[sinceIndex + 1]
      : undefined;
  if (since === undefined) {
    const catalog = await loadUpdatesCatalog();
    since = catalog.releases[0]?.meta.date ?? "7 days ago";
  }
  const commits = readGitCommits(since);
  const report = analyzeAuditCommits(since, commits);
  process.stdout.write(
    args.includes("--json")
      ? `${JSON.stringify(report, null, 2)}\n`
      : formatReport(report),
  );
}
