#!/usr/bin/env bun
/**
 * Language coverage: every tracked file outside `sandbox/` has a formatter and
 * a linter that CI runs on it, or a recorded reason why not.
 *
 * The universe is `git ls-files`, never a directory exclusion. Each file gets
 * a type from its name or shebang (`fileTypeOf` in
 * `scripts/tools/quality-ratchet-files.ts`, which the quality ratchet shares),
 * and each aspect (format, lint) gets the tools that reach it (`owners.ts`).
 * A file aspect with no tool must match an exemption or a counted gap in
 * `exemptions.json` (`allowlist.ts`). The check runs in enforce mode: every
 * gap is counted per workspace and only shrinks. Adding a new unowned file of
 * any type (even one without a tool yet) fails the check unless a tool reaches
 * it or it matches a recorded exemption.
 *
 *   bun run check-language-coverage           # enforce coverage
 *   bun run check-language-coverage --shrink  # lower gap counts after a fix
 */

import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { dormantCharts } from "../../../packages/homelab/src/cdk8s/src/resources/companions/dormant.ts";
import { run } from "../../lib/run.ts";
import { VERIFY_TASKS } from "../../verify-tasks.ts";
import {
  ASPECTS,
  type ClassifiedFile,
  evaluate,
  type Evaluation,
  type ExemptionsFile,
  ExemptionsFileSchema,
  shrink,
} from "./allowlist.ts";
import {
  trackedPythonScripts,
  unhashedPythonScripts,
} from "../../tools/python-scripts.ts";
import { fileTypeOf, needsShebang } from "../../tools/quality-ratchet-files.ts";
import {
  configIgnores,
  oxlintReach,
  oxlintRuns,
  PRESET_SOURCE,
  staleComputedIgnores,
} from "./oxlint.ts";
import {
  type ReachContext,
  toolsReaching,
  unwiredRootTools,
} from "./owners.ts";
import { spotlessKotlinRoots } from "./gradle.ts";
import { globMatcher, gitignoreMatcher } from "./patterns.ts";
import {
  loadWorkspaces,
  ownerWorkspace,
  type Workspace,
} from "./workspaces.ts";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..");
export const EXEMPTIONS_FILE =
  "scripts/checks/language-coverage/exemptions.json";

type TrackedFile = { readonly path: string; readonly symlink: boolean };

async function trackedFiles(): Promise<TrackedFile[]> {
  const result = await run(
    ["git", "ls-files", "-z", "-s", "--", ".", ":(exclude)sandbox/**"],
    { capture: true, secret: true, cwd: ROOT },
  );
  const entries = result.stdout.split("\0").filter((entry) => entry !== "");
  const files = entries.map((entry) => {
    const [meta = "", filePath = ""] = entry.split("\t");
    const mode = meta.split(" ")[0];
    return { path: filePath, symlink: mode === "120000" || mode === "160000" };
  });
  const present = await Promise.all(
    files.map(
      async (file) =>
        file.symlink || (await Bun.file(`${ROOT}/${file.path}`).exists()),
    ),
  );
  return files.filter((_, index) => present[index] === true);
}

async function firstLine(filePath: string): Promise<string> {
  const head = await Bun.file(`${ROOT}/${filePath}`).slice(0, 256).text();
  return head.split("\n")[0] ?? "";
}

/** The workspace directory, else `packages/<name>`, else the top directory, else `.`. */
export function groupOf(
  workspaces: readonly Workspace[],
  filePath: string,
): string {
  const owner = ownerWorkspace(workspaces, filePath);
  if (owner !== undefined) return owner.dir;
  const parts = filePath.split("/");
  if (parts.length === 1) return ".";
  return parts[0] === "packages" && parts.length > 2
    ? `packages/${parts[1] ?? ""}`
    : (parts[0] ?? ".");
}

const IgnoreListSchema = z.object({ ignorePatterns: z.array(z.string()) });
const MarkdownlintSchema = z.object({ ignores: z.array(z.string()) });
const RuffSchema = z.object({ exclude: z.array(z.string()) });
const PyrightSchema = z.object({ exclude: z.array(z.string()) });
const PhpstanSchema = z.object({
  parameters: z.object({ paths: z.array(z.string()) }),
});
const TurboSchema = z.object({
  tasks: z.record(
    z.string(),
    z.object({ inputs: z.array(z.string()).optional() }),
  ),
});
const RootPackageSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

async function text(file: string): Promise<string> {
  return Bun.file(`${ROOT}/${file}`).text();
}

function helmChartMetadata(
  files: readonly TrackedFile[],
  workspaces: readonly Workspace[],
): ReadonlySet<string> {
  const homelab = workspaces.find(({ dir }) => dir === "packages/homelab");
  if (homelab?.commands.includes("bun scripts/helm/lint-helm.ts") !== true)
    return new Set();
  const dormant = dormantCharts();
  return new Set(
    files.flatMap(({ path: file }) => {
      const chart =
        /^packages\/homelab\/src\/cdk8s\/helm\/([^/]+)\/Chart\.yaml$/u.exec(
          file,
        )?.[1];
      return chart !== undefined && !dormant.has(chart) ? [file] : [];
    }),
  );
}

async function reachContext(
  files: readonly TrackedFile[],
  workspaces: readonly Workspace[],
  errors: string[],
): Promise<ReachContext> {
  const configs = await Promise.all(
    files
      .filter(
        (file) =>
          file.path === "oxlint.config.ts" ||
          file.path.endsWith("/oxlint.config.ts"),
      )
      .map(async (file) => ({ path: file.path, text: await text(file.path) })),
  );
  errors.push(...staleComputedIgnores(configs));
  const gradleScripts = await Promise.all(
    files
      .filter((file) => file.path.endsWith(".gradle.kts"))
      .map(async (file) => ({ path: file.path, text: await text(file.path) })),
  );
  const phpstanPaths = await Promise.all(
    files
      .filter((file) => path.posix.basename(file.path) === "phpstan.neon")
      .map(
        async (file) =>
          [
            path.posix.dirname(file.path),
            PhpstanSchema.parse(parse(await text(file.path))).parameters.paths,
          ] as const,
      ),
  );
  return {
    oxfmtIgnored: gitignoreMatcher(
      IgnoreListSchema.parse(Bun.JSONC.parse(await text(".oxfmtrc.json")))
        .ignorePatterns,
    ),
    markdownlintIgnored: globMatcher(
      MarkdownlintSchema.parse(
        Bun.JSONC.parse(await text(".markdownlint-cli2.jsonc")),
      ).ignores,
    ),
    ruffExcluded: gitignoreMatcher(
      RuffSchema.parse(Bun.TOML.parse(await text("ruff.toml"))).exclude,
    ),
    pyrightExcluded: gitignoreMatcher(
      PyrightSchema.parse(Bun.JSONC.parse(await text("pyrightconfig.json")))
        .exclude,
    ),
    oxlint: oxlintReach(
      workspaces.flatMap((workspace) => oxlintRuns(workspace)),
      configIgnores(await text(PRESET_SOURCE), configs),
    ),
    workspace: (filePath) => ownerWorkspace(workspaces, filePath),
    spotlessKotlin: spotlessKotlinRoots(gradleScripts),
    phpstanPaths: new Map(phpstanPaths),
    helmChartMetadata: helmChartMetadata(files, workspaces),
  };
}

export type Coverage = {
  readonly files: readonly ClassifiedFile[];
  readonly symlinks: number;
  readonly errors: readonly string[];
};

export async function measure(): Promise<Coverage> {
  const errors: string[] = [];
  const rootPackage = RootPackageSchema.parse(
    await Bun.file(`${ROOT}/package.json`).json(),
  );
  errors.push(...unwiredRootTools(rootPackage.scripts, VERIFY_TASKS));
  const turbo = TurboSchema.parse(Bun.JSONC.parse(await text("turbo.json")));
  errors.push(
    ...unhashedPythonScripts(
      await trackedPythonScripts(),
      (task) => turbo.tasks[task]?.inputs ?? [],
    ),
  );
  const tracked = await trackedFiles();
  const workspaces = await loadWorkspaces(ROOT, VERIFY_TASKS);
  const context = await reachContext(tracked, workspaces, errors);
  const regular = tracked.filter((file) => !file.symlink);
  const files = await Promise.all(
    regular.map(async ({ path: filePath }): Promise<ClassifiedFile> => {
      const shebang = needsShebang(filePath)
        ? await firstLine(filePath)
        : undefined;
      const type = fileTypeOf(filePath, shebang);
      const file = { path: filePath, firstLine: shebang };
      return {
        path: filePath,
        type,
        group: groupOf(workspaces, filePath),
        tools: {
          format: toolsReaching(file, type, "format", context),
          lint: toolsReaching(file, type, "lint", context),
        },
      };
    }),
  );
  return { files, symlinks: tracked.length - regular.length, errors };
}

function countBy<T>(
  items: readonly T[],
  key: (item: T) => string,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items)
    counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

function summarize(counts: ReadonlyMap<string, number>): string {
  return [...counts]
    .toSorted(([, a], [, b]) => b - a)
    .map(([name, count]) => `${name} ${count.toString()}`)
    .join(", ");
}

export function report(
  coverage: Coverage,
  allowlist: ExemptionsFile,
  evaluation: Evaluation,
): string {
  const byType = new Map<string, ClassifiedFile[]>();
  for (const file of coverage.files) {
    const key = file.type ?? "(no type)";
    byType.set(key, [...(byType.get(key) ?? []), file]);
  }
  const holeCount = (type: string, aspect: string): number =>
    [...evaluation.holes.values()]
      .filter(
        ({ hole }) =>
          (hole.type ?? "(no type)") === type && hole.aspect === aspect,
      )
      .reduce((sum, { paths }) => sum + paths.length, 0);
  const lines = [
    "| Type | Files | Formatter | Linter | Format gaps | Lint gaps |",
    "| --- | ---: | --- | --- | ---: | ---: |",
  ];
  for (const [type, files] of [...byType].toSorted(
    ([, a], [, b]) => b.length - a.length,
  )) {
    const [format, lint] = ASPECTS.map(
      (aspect) =>
        summarize(
          countBy(
            files.filter((file) => file.tools[aspect].length > 0),
            (file) => file.tools[aspect].join(" + "),
          ),
        ) || "none",
    );
    lines.push(
      `| ${type} | ${files.length.toString()} | ${format ?? ""} | ${lint ?? ""} | ${holeCount(type, "format").toString()} | ${holeCount(type, "lint").toString()} |`,
    );
  }
  const exemptFiles = [...evaluation.exempted.values()].reduce(
    (sum, count) => sum + count,
    0,
  );
  const gaps = Object.values(allowlist.gaps);
  const groups = gaps.flatMap((gap) => Object.values(gap.files));
  const gapFiles = groups.reduce((sum, count) => sum + count, 0);
  lines.push(
    "",
    `${coverage.files.length.toString()} tracked files outside sandbox/ (plus ${coverage.symlinks.toString()} symlinks, whose targets are checked where they live).`,
    `Exemptions: ${allowlist.exemptions.length.toString()} entries covering ${exemptFiles.toString()} file aspects.`,
    `Enforced gaps (counted per workspace; shrink-only): ${gaps.length.toString()} type and aspect pairs in ${groups.length.toString()} groups, covering ${gapFiles.toString()} file aspects.`,
  );
  return lines.join("\n");
}

async function main(argv: readonly string[]): Promise<number> {
  const allowlist = ExemptionsFileSchema.parse(
    await Bun.file(`${ROOT}/${EXEMPTIONS_FILE}`).json(),
  );
  const coverage = await measure();
  const evaluation = evaluate(coverage.files, allowlist);
  if (argv.includes("--shrink")) {
    const next = shrink(allowlist, evaluation);
    await Bun.write(
      `${ROOT}/${EXEMPTIONS_FILE}`,
      `${JSON.stringify(next, null, 2)}\n`,
    );
    console.log("language coverage: gap counts lowered to what remains");
    return 0;
  }
  console.log(report(coverage, allowlist, evaluation));
  const errors = [...coverage.errors, ...evaluation.errors];
  if (errors.length > 0) {
    console.error(
      `\nLanguage coverage check failed:\n${errors.map((error) => `- ${error}`).join("\n")}`,
    );
    return 1;
  }
  console.log(
    "\nlanguage coverage (enforce mode): every tracked file has a tool, an exemption or a counted shrink-only gap",
  );
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main(Bun.argv.slice(2));
}
