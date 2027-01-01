import {
  access,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
import { DATA_DIR } from "./config.ts";

export const PROBLEMS_LIST_FILENAME = "problems-list.json.gz";
const SHARD_PATTERN = /^problems-(\d+)\.json\.gz$/;

/**
 * Three gzip-compressed shards keep every tracked archive file well under
 * the repository's 5 MB tracked-file limit while shrinking 3,880 JSON files
 * (~47.8 MB) to 4 files (~8.7 MB) with zero new language-coverage exemptions.
 */
export const DEFAULT_SHARD_COUNT = 3;
export const DEFAULT_GZIP_LEVEL = 9;

const ShardRecordSchema = z.record(z.string(), z.unknown());
const ProblemListArchiveSchema = z.array(z.unknown());

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function compressJson(value: unknown, level: number): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  return gzipSync(payload, { level });
}

function decompressJson<T>(buffer: Buffer, schema: z.ZodType<T>): T {
  const raw = gunzipSync(buffer).toString("utf8");
  return schema.parse(JSON.parse(raw));
}

async function writeAtomic(filePath: string, data: Buffer): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, data);
  await rename(tmpPath, filePath);
}

async function listProblemShards(dataDir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dataDir);
  } catch (error: unknown) {
    if (isEnoent(error)) return [];
    throw error;
  }

  return entries
    .filter((entry) => SHARD_PATTERN.test(entry))
    .sort((a, b) => {
      const aMatch = SHARD_PATTERN.exec(a);
      const bMatch = SHARD_PATTERN.exec(b);
      const aNum = aMatch?.[1] === undefined ? 0 : Number(aMatch[1]);
      const bNum = bMatch?.[1] === undefined ? 0 : Number(bMatch[1]);
      return aNum - bNum || compareCodeUnits(a, b);
    });
}

export async function hasProblemsList(
  dataDir: string = DATA_DIR,
): Promise<boolean> {
  try {
    await access(path.join(dataDir, PROBLEMS_LIST_FILENAME));
    return true;
  } catch (error: unknown) {
    if (isEnoent(error)) return false;
    throw error;
  }
}

export async function readProblemsList(
  dataDir: string = DATA_DIR,
): Promise<unknown[]> {
  const filePath = path.join(dataDir, PROBLEMS_LIST_FILENAME);
  const compressed = await readFile(filePath);
  return decompressJson(compressed, ProblemListArchiveSchema);
}

export async function writeProblemsList(
  list: unknown,
  dataDir: string = DATA_DIR,
  level: number = DEFAULT_GZIP_LEVEL,
): Promise<string> {
  const filePath = path.join(dataDir, PROBLEMS_LIST_FILENAME);
  await writeAtomic(filePath, compressJson(list, level));
  return filePath;
}

async function loadShards(
  dataDir: string,
  shards: string[],
): Promise<Map<string, unknown>> {
  const problems = new Map<string, unknown>();

  for (const shard of shards) {
    const filePath = path.join(dataDir, shard);
    const compressed = await readFile(filePath);
    const parsed = decompressJson(compressed, ShardRecordSchema);

    for (const [slug, question] of Object.entries(parsed)) {
      if (problems.has(slug)) {
        throw new Error(
          `Duplicate problem slug "${slug}" found in shard ${shard}`,
        );
      }
      problems.set(slug, question);
    }
  }

  return problems;
}

export async function readAllProblems(
  dataDir: string = DATA_DIR,
): Promise<Map<string, unknown>> {
  const shards = await listProblemShards(dataDir);
  if (shards.length === 0) {
    throw new Error(
      `No problem archive shards (problems-*.json.gz) found in ${dataDir}`,
    );
  }
  return loadShards(dataDir, shards);
}

export async function readAllProblemsIfExists(
  dataDir: string = DATA_DIR,
): Promise<Map<string, unknown>> {
  const shards = await listProblemShards(dataDir);
  if (shards.length === 0) return new Map();
  return loadShards(dataDir, shards);
}

export type WriteProblemsOptions = {
  shardCount?: number;
  level?: number;
};

export async function writeAllProblems(
  problems: Map<string, unknown> | Record<string, unknown>,
  dataDir: string = DATA_DIR,
  options: WriteProblemsOptions = {},
): Promise<string[]> {
  const shardCount = options.shardCount ?? DEFAULT_SHARD_COUNT;
  const level = options.level ?? DEFAULT_GZIP_LEVEL;

  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new Error(
      `shardCount must be a positive integer, got ${String(shardCount)}`,
    );
  }

  const entries =
    problems instanceof Map
      ? [...problems.entries()]
      : Object.entries(problems);
  entries.sort(([a], [b]) => compareCodeUnits(a, b));

  const perShard = Math.ceil(entries.length / shardCount);
  const writtenNames = new Set<string>();
  const writtenPaths: string[] = [];

  for (let i = 0; i < shardCount; i++) {
    const start = i * perShard;
    const slice = entries.slice(start, start + perShard);
    const shardObj: Record<string, unknown> = {};
    for (const [slug, question] of slice) {
      shardObj[slug] = question;
    }

    const fileName = `problems-${String(i)}.json.gz`;
    const filePath = path.join(dataDir, fileName);
    await writeAtomic(filePath, compressJson(shardObj, level));
    writtenNames.add(fileName);
    writtenPaths.push(filePath);
  }

  const existingShards = await listProblemShards(dataDir);
  for (const existing of existingShards) {
    if (!writtenNames.has(existing)) {
      await unlink(path.join(dataDir, existing));
    }
  }

  return writtenPaths;
}
