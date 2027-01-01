import { stat } from "node:fs/promises";
import { z } from "zod";
import { runCommand as defaultRunCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import { captureBinaryCommand } from "#activities/command-runner.ts";
import {
  compareShowcaseImages,
  type ComparePngOptions,
  type PngComparisonResult,
} from "./scout-image-compare.ts";

export const DEFAULT_TARGET_ASSET_KINDS = [
  "discord-screenshot",
  "competition-graph",
  "report-graph",
] as const;

type RunCommand = typeof defaultRunCommand;

export const ShowcaseAssetFileSchema = z.looseObject({
  version: z.number().optional(),
  generatedAt: z.string().optional(),
  assets: z.array(z.record(z.string(), z.unknown())).optional(),
});

async function defaultReadBaselineBytes(
  cwd: string,
  gitPath: string,
): Promise<Uint8Array> {
  const res = await captureBinaryCommand(["git", "show", gitPath], { cwd });
  if (res.exitCode !== 0)
    throw new Error(`Git show failed ${gitPath}: ${res.stderr}`);
  return res.stdout;
}

const ShowcaseRecordSchema = z.record(z.string(), z.unknown());
const ShowcaseAssetsArraySchema = z.array(ShowcaseRecordSchema);

async function readEligibleAssetFileNames(
  assetIndexPath: string,
  targetKinds: readonly string[],
): Promise<Set<string>> {
  const indexFile = Bun.file(assetIndexPath);
  if (!(await indexFile.exists())) return new Set();
  const raw: unknown = JSON.parse(await indexFile.text());
  const parsed = ShowcaseAssetFileSchema.parse(raw);
  const names = (parsed.assets ?? []).flatMap((a) => {
    const fn = a["fileName"],
      k = a["kind"];
    return typeof fn === "string" &&
      typeof k === "string" &&
      targetKinds.includes(k)
      ? [fn]
      : [];
  });
  return new Set(names);
}

async function updateAssetIndexLengths(
  assetIndexPath: string,
  repoDir: string,
  revertedPaths: readonly string[],
): Promise<void> {
  const indexFile = Bun.file(assetIndexPath);
  if (!(await indexFile.exists())) return;
  const raw: unknown = JSON.parse(await indexFile.text());
  ShowcaseAssetFileSchema.parse(raw);
  const root = ShowcaseRecordSchema.parse(raw);
  const assets = ShowcaseAssetsArraySchema.parse(root["assets"]);
  let updated = false;
  for (const asset of assets) {
    const fn = asset["fileName"];
    const match =
      typeof fn === "string"
        ? revertedPaths.find((p) => p.endsWith(`/${fn}`))
        : undefined;
    if (match === undefined) continue;
    const fileStat = await stat(`${repoDir}/${match}`);
    if (asset["byteLength"] !== fileStat.size) {
      asset["byteLength"] = fileStat.size;
      updated = true;
    }
  }
  if (updated) {
    root["assets"] = assets;
    await Bun.write(assetIndexPath, `${JSON.stringify(root, null, 2)}\n`);
  }
}

export type DiscardShowcaseImageNoiseInput = {
  repoDir: string;
  changedFiles: readonly string[];
  assetIndexPath?: string | undefined;
  component?: string | undefined;
  comparisonOptions?: ComparePngOptions | undefined;
  targetAssetKinds?: readonly string[] | undefined;
  runCommand?: RunCommand | undefined;
  readBaselineBytes?:
    | ((repoDir: string, gitPath: string) => Promise<Uint8Array>)
    | undefined;
};

type RestoreOptions = ComparePngOptions & {
  readBaseline: (d: string, p: string) => Promise<Uint8Array>;
};

async function evaluateImageDrift(
  path: string,
  repoDir: string,
  opts: RestoreOptions,
  runCommand: RunCommand,
): Promise<PngComparisonResult | undefined> {
  const fullPath = `${repoDir}/${path}`;
  if (!(await Bun.file(fullPath).exists())) return undefined;
  const tracked = await runCommand(["git", "ls-files", "--", path], {
    cwd: repoDir,
  });
  if (tracked.length === 0) return undefined;
  try {
    const [curr, base] = await Promise.all([
      Bun.file(fullPath).bytes(),
      opts.readBaseline(repoDir, `HEAD:${path}`),
    ]);
    return await compareShowcaseImages(curr, base, opts);
  } catch {
    return undefined;
  }
}

export async function discardShowcaseImageNoise(
  input: DiscardShowcaseImageNoiseInput,
): Promise<string[]> {
  const runCommand = input.runCommand ?? defaultRunCommand;
  const readBaseline = input.readBaselineBytes ?? defaultReadBaselineBytes;
  const targetKinds = input.targetAssetKinds ?? DEFAULT_TARGET_ASSET_KINDS;

  const imagePaths = input.changedFiles.filter(
    (path) => path.endsWith(".png") || path.endsWith(".webp"),
  );
  if (imagePaths.length === 0) return [];

  const eligibleFileNames =
    input.assetIndexPath === undefined
      ? undefined
      : await readEligibleAssetFileNames(input.assetIndexPath, targetKinds);
  const eligiblePaths =
    eligibleFileNames === undefined
      ? imagePaths
      : imagePaths.filter((p) => {
          const fn = p.split("/").pop();
          return fn !== undefined && eligibleFileNames.has(fn);
        });
  if (eligiblePaths.length === 0) return [];

  const reverted: string[] = [];
  const opts: RestoreOptions = { ...input.comparisonOptions, readBaseline };
  for (const path of eligiblePaths) {
    const cmp = await evaluateImageDrift(path, input.repoDir, opts, runCommand);
    if (
      cmp !== undefined &&
      cmp.identicalDimensions &&
      !cmp.hasSignificantVisualChange
    ) {
      await runCommand(["git", "restore", "--", path], { cwd: input.repoDir });
      reverted.push(path);
    }
  }

  if (reverted.length > 0 && input.assetIndexPath !== undefined) {
    await updateAssetIndexLengths(
      input.assetIndexPath,
      input.repoDir,
      reverted,
    );
    console.warn(
      JSON.stringify({
        level: "info",
        msg: "Generated refresh discarded showcase image noise",
        component: input.component ?? "temporal-generated-refresh",
        files: reverted,
      }),
    );
  }
  return reverted;
}
