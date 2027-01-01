/**
 * Extracts inline shell blocks from CI and hook YAML configurations
 * (GitHub workflows, Woodpecker pipelines, and `lefthook.yml`) and checks them
 * with `shellcheck` using the repository's `.shellcheckrc`.
 */

import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";

import { runAllowExit } from "../lib/run.ts";
import { trackedExistingFiles } from "../lib/tracked-files.ts";

const ROOT = path.resolve(import.meta.dir, "..", "..");

const POSIX_SHELLS = new Set(["sh", "bash", "dash", "ksh"]);

export type InlineShellBlock = {
  readonly sourceFile: string;
  readonly label: string;
  readonly shell: "sh" | "bash";
  readonly script: string;
  readonly envVars: readonly string[];
};

const EnvMapSchema = z.record(z.string(), z.unknown());

const DefaultsSchema = z.looseObject({
  run: z.looseObject({ shell: z.string().optional() }).optional(),
});

const GitHubStepSchema = z.looseObject({
  name: z.string().optional(),
  shell: z.string().optional(),
  run: z.string().optional(),
  env: EnvMapSchema.optional(),
});

const GitHubJobSchema = z.looseObject({
  defaults: DefaultsSchema.optional(),
  env: EnvMapSchema.optional(),
  steps: z.array(GitHubStepSchema).optional(),
});

const GitHubWorkflowSchema = z.looseObject({
  defaults: DefaultsSchema.optional(),
  env: EnvMapSchema.optional(),
  jobs: z.record(z.string(), GitHubJobSchema).optional(),
});

const WoodpeckerStepSchema = z.looseObject({
  name: z.string().optional(),
  commands: z.array(z.unknown()).optional(),
  environment: EnvMapSchema.optional(),
});

const WoodpeckerPipelineSchema = z.looseObject({
  steps: z
    .union([
      z.array(WoodpeckerStepSchema),
      z.record(z.string(), WoodpeckerStepSchema),
    ])
    .optional(),
  pipeline: z
    .union([
      z.array(WoodpeckerStepSchema),
      z.record(z.string(), WoodpeckerStepSchema),
    ])
    .optional(),
});

const LefthookSkipEntrySchema = z.union([
  z.string(),
  z.boolean(),
  z.looseObject({ run: z.string().optional() }),
]);

type LefthookNode = {
  readonly name?: string | undefined;
  readonly run?: string | undefined;
  readonly skip?:
    | readonly z.infer<typeof LefthookSkipEntrySchema>[]
    | undefined;
  readonly jobs?: readonly LefthookNode[] | undefined;
  readonly group?:
    | { readonly jobs?: readonly LefthookNode[] | undefined }
    | undefined;
};

const LefthookNodeSchema: z.ZodType<LefthookNode> = z.lazy(() =>
  z.looseObject({
    name: z.string().optional(),
    run: z.string().optional(),
    skip: z.array(LefthookSkipEntrySchema).optional(),
    jobs: z.array(LefthookNodeSchema).optional(),
    group: z
      .looseObject({ jobs: z.array(LefthookNodeSchema).optional() })
      .optional(),
  }),
);

const LefthookConfigSchema = z.record(z.string(), z.unknown());

/** True when `filePath` is a YAML config that may contain inline shell blocks. */
export function isInlineShellConfigFile(filePath: string): boolean {
  if (filePath === "lefthook.yml" || filePath === "lefthook.yaml") return true;
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/u.test(filePath)) return true;
  if (/^\.woodpecker(?:[^/]*|\/.+)\.ya?ml$/u.test(filePath)) return true;
  return false;
}

function normalizeShellName(
  raw: string | undefined,
): "sh" | "bash" | undefined {
  if (raw === undefined) return "bash";
  const token = raw.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  if (!POSIX_SHELLS.has(token)) return undefined;
  return token === "sh" || token === "dash" ? "sh" : "bash";
}

function extractJobBlocks(
  jobId: string,
  job: z.infer<typeof GitHubJobSchema>,
  workflow: {
    readonly sourceFile: string;
    readonly defaultShell: string | undefined;
    readonly envVars: readonly string[];
  },
): InlineShellBlock[] {
  const defaultShell = job.defaults?.run?.shell ?? workflow.defaultShell;
  const jobEnv = [...workflow.envVars, ...Object.keys(job.env ?? {})];
  const blocks: InlineShellBlock[] = [];
  for (const [index, step] of (job.steps ?? []).entries()) {
    if (step.run === undefined) continue;
    const shell = normalizeShellName(step.shell ?? defaultShell);
    if (shell === undefined) continue;
    const stepName =
      step.name !== undefined && step.name.trim() !== ""
        ? step.name.trim()
        : `step-${(index + 1).toString()}`;
    blocks.push({
      sourceFile: workflow.sourceFile,
      label: `${jobId} / ${stepName}`,
      shell,
      script: step.run,
      envVars: [...jobEnv, ...Object.keys(step.env ?? {})],
    });
  }
  return blocks;
}

/** Extract `run:` shell blocks from a GitHub Actions workflow YAML document. */
export function extractGitHubWorkflowBlocks(
  sourceFile: string,
  yamlText: string,
): InlineShellBlock[] {
  const parsed = GitHubWorkflowSchema.safeParse(parse(yamlText));
  if (!parsed.success || parsed.data.jobs === undefined) return [];
  const workflow = {
    sourceFile,
    defaultShell: parsed.data.defaults?.run?.shell,
    envVars: Object.keys(parsed.data.env ?? {}),
  };
  return Object.entries(parsed.data.jobs).flatMap(([jobId, job]) =>
    extractJobBlocks(jobId, job, workflow),
  );
}

/** Extract `commands:` shell blocks from a Woodpecker CI YAML document. */
export function extractWoodpeckerBlocks(
  sourceFile: string,
  yamlText: string,
): InlineShellBlock[] {
  const parsed = WoodpeckerPipelineSchema.safeParse(parse(yamlText));
  if (!parsed.success) return [];
  const container = parsed.data.steps ?? parsed.data.pipeline;
  if (container === undefined) return [];
  const stepEntries = Array.isArray(container)
    ? container.map(
        (step, index) =>
          [step.name ?? `step-${(index + 1).toString()}`, step] as const,
      )
    : Object.entries(container);

  const blocks: InlineShellBlock[] = [];
  for (const [stepName, step] of stepEntries) {
    const commands = (step.commands ?? []).flatMap((command) =>
      typeof command === "string" ? [command] : [],
    );
    if (commands.length === 0) continue;
    blocks.push({
      sourceFile,
      label: stepName,
      shell: "sh",
      script: commands.join("\n"),
      envVars: Object.keys(step.environment ?? {}),
    });
  }
  return blocks;
}

function normalizeLefthookPlaceholders(script: string): string {
  return script
    .replaceAll("{staged_files}", '"$@"')
    .replaceAll("{all_files}", '"$@"')
    .replaceAll("{files}", '"$@"')
    .replaceAll("{push_files}", '"$@"')
    .replaceAll(/\{(\d+)\}/gu, '"$$$1"');
}

function collectLefthookSkipBlocks(
  sourceFile: string,
  label: string,
  skip: readonly z.infer<typeof LefthookSkipEntrySchema>[] | undefined,
  blocks: InlineShellBlock[],
): void {
  for (const [index, entry] of (skip ?? []).entries()) {
    if (typeof entry === "object" && entry.run !== undefined) {
      blocks.push({
        sourceFile,
        label: `${label}[skip-${(index + 1).toString()}]`,
        shell: "sh",
        script: normalizeLefthookPlaceholders(entry.run),
        envVars: [],
      });
    }
  }
}

function collectLefthookNode(
  sourceFile: string,
  node: LefthookNode,
  prefix: string,
  blocks: InlineShellBlock[],
): void {
  const label =
    node.name !== undefined && node.name.trim() !== ""
      ? `${prefix}/${node.name.trim()}`
      : prefix;

  if (node.run !== undefined) {
    blocks.push({
      sourceFile,
      label,
      shell: "sh",
      script: normalizeLefthookPlaceholders(node.run),
      envVars: [],
    });
  }
  collectLefthookSkipBlocks(sourceFile, label, node.skip, blocks);
  for (const child of node.jobs ?? []) {
    collectLefthookNode(sourceFile, child, label, blocks);
  }
  for (const child of node.group?.jobs ?? []) {
    collectLefthookNode(sourceFile, child, label, blocks);
  }
}

/** Extract `run:` and `skip[].run` shell blocks from `lefthook.yml`. */
export function extractLefthookBlocks(
  sourceFile: string,
  yamlText: string,
): InlineShellBlock[] {
  const parsed = LefthookConfigSchema.safeParse(parse(yamlText));
  if (!parsed.success) return [];
  const blocks: InlineShellBlock[] = [];
  for (const [hook, value] of Object.entries(parsed.data)) {
    const node = LefthookNodeSchema.safeParse(value);
    if (node.success) {
      collectLefthookNode(sourceFile, node.data, hook, blocks);
    }
  }
  return blocks;
}

export function extractInlineShellBlocks(
  sourceFile: string,
  yamlText: string,
): InlineShellBlock[] {
  if (sourceFile === "lefthook.yml" || sourceFile === "lefthook.yaml") {
    return extractLefthookBlocks(sourceFile, yamlText);
  }
  if (sourceFile.startsWith(".github/workflows/")) {
    return extractGitHubWorkflowBlocks(sourceFile, yamlText);
  }
  if (sourceFile.startsWith(".woodpecker")) {
    return extractWoodpeckerBlocks(sourceFile, yamlText);
  }
  return [];
}

function renderBlockScript(block: InlineShellBlock): string {
  const shebang = block.shell === "sh" ? "#!/bin/sh" : "#!/usr/bin/env bash";
  const envDecls = [...new Set(block.envVars)]
    .filter((name) => /^[A-Za-z_]\w*$/u.test(name))
    .map((name) => `: "\${${name}:-}"`);
  return [shebang, ...envDecls, block.script, ""].join("\n");
}

export type InlineShellCheckResult = {
  readonly checkedFiles: number;
  readonly checkedBlocks: number;
  readonly failures: readonly string[];
};

/** Run `shellcheck` over extracted inline shell blocks using `.shellcheckrc`. */
export async function checkInlineShellBlocks(
  blocks: readonly InlineShellBlock[],
  repoRoot = ROOT,
): Promise<InlineShellCheckResult> {
  if (blocks.length === 0) {
    return { checkedFiles: 0, checkedBlocks: 0, failures: [] };
  }
  const scratch = await mkdtemp(path.join(tmpdir(), "shellcheck-inline-"));
  try {
    const rcPath = path.join(repoRoot, ".shellcheckrc");
    if (await Bun.file(rcPath).exists()) {
      await copyFile(rcPath, path.join(scratch, ".shellcheckrc"));
    }
    const byTempPath = new Map<string, InlineShellBlock>();
    const tempFiles: string[] = [];
    for (const [index, block] of blocks.entries()) {
      const tempFile = path.join(scratch, `block-${index.toString()}.sh`);
      await writeFile(tempFile, renderBlockScript(block));
      byTempPath.set(tempFile, block);
      tempFiles.push(tempFile);
    }

    const result = await runAllowExit(
      ["shellcheck", "-f", "gcc", ...tempFiles],
      {
        cwd: scratch,
        capture: true,
        echoCapturedStdout: false,
      },
    );
    const uniqueFiles = new Set(blocks.map((block) => block.sourceFile)).size;
    if (result.exitCode === 0) {
      return {
        checkedFiles: uniqueFiles,
        checkedBlocks: blocks.length,
        failures: [],
      };
    }

    const rawLines = [result.stdout.trim(), result.stderr.trim()]
      .filter((part) => part !== "")
      .join("\n")
      .split("\n")
      .filter((line) => line.trim() !== "");

    const failures = rawLines.map((line) => {
      for (const [tempFile, block] of byTempPath) {
        if (line.startsWith(`${tempFile}:`)) {
          return `${block.sourceFile} [${block.label}]${line.slice(tempFile.length)}`;
        }
      }
      return line;
    });
    return {
      checkedFiles: uniqueFiles,
      checkedBlocks: blocks.length,
      failures,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function checkTrackedInlineShell(
  trackedFiles?: readonly string[],
  repoRoot = ROOT,
): Promise<InlineShellCheckResult> {
  const tracked = trackedFiles ?? (await trackedExistingFiles());
  const configFiles = tracked
    .filter((file) => isInlineShellConfigFile(file))
    .toSorted();
  const blocks: InlineShellBlock[] = [];
  for (const file of configFiles) {
    const fullPath = path.isAbsolute(file) ? file : path.join(repoRoot, file);
    const text = await Bun.file(fullPath).text();
    blocks.push(...extractInlineShellBlocks(file, text));
  }
  return checkInlineShellBlocks(blocks, repoRoot);
}
