import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { parse as yamlParse } from "yaml";
import { HelmValueSchema, RecordSchema } from "./schemas.js";
import type { HelmValue } from "./schemas.js";
import type { ChartInfo, JSONSchemaProperty } from "./types.js";
import { parseYAMLComments } from "./yaml-comments.js";

export type FetchedHelmChart = {
  values: HelmValue;
  schema: JSONSchemaProperty | null;
  yamlComments: Map<string, string>;
};

const MissingFileError = z.object({ code: z.literal("ENOENT") });

async function loadJsonSchema(
  chartPath: string,
): Promise<JSONSchemaProperty | null> {
  const schemaPath = path.join(chartPath, "values.schema.json");
  let schemaContent: string;
  try {
    schemaContent = await readFile(schemaPath, "utf8");
  } catch (error: unknown) {
    if (MissingFileError.safeParse(error).success) {
      return null;
    }
    throw new Error(`Failed to read ${schemaPath}`, { cause: error });
  }

  const parsed: unknown = JSON.parse(schemaContent);
  return RecordSchema.parse(parsed);
}

async function runCommand(
  command: string,
  args: readonly string[],
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      reject(
        new Error(`Failed to start ${command}: ${error.message}`, {
          cause: error,
        }),
      );
    });
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      const status = signal === null ? String(code) : `signal ${signal}`;
      reject(
        new Error(
          `${command} ${args.join(" ")} failed with ${status}: ${stderr.trim()}`,
        ),
      );
    });
  });
}

async function resolveUntarredChartDir(
  tempDir: string,
  fallbackName: string,
): Promise<string> {
  const fallback = path.join(tempDir, fallbackName);
  const entries = await readdir(tempDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name === fallbackName) {
      return fallback;
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      return path.join(tempDir, entry.name);
    }
  }
  throw new Error(`Helm did not extract a chart directory in ${tempDir}`);
}

export type FetchHelmChartOptions = {
  /** Expected SHA-256 digest (`sha256:<64-hex>`) of the downloaded `.tgz` archive. */
  expectedDigest?: string;
};

const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/u;

/**
 * Verify that downloaded Helm chart `.tgz` archive bytes match the committed
 * SHA-256 digest. Fails closed on missing/invalid digest format or mismatch.
 */
export function verifyChartArchiveDigest(
  bytes: Uint8Array,
  expectedDigest: string,
  chartLabel = "Helm chart",
): void {
  if (!SHA256_DIGEST.test(expectedDigest)) {
    throw new Error(
      `Invalid expected SHA-256 digest for ${chartLabel}: ${expectedDigest}`,
    );
  }
  const actualDigest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  if (actualDigest !== expectedDigest) {
    throw new Error(
      `${chartLabel} archive SHA-256 mismatch: expected ${expectedDigest}, got ${actualDigest}`,
    );
  }
}

async function findDownloadedArchive(tempDir: string): Promise<string> {
  const entries = await readdir(tempDir, { withFileTypes: true });
  const archives = entries.filter(
    (entry) => entry.isFile() && entry.name.endsWith(".tgz"),
  );
  if (archives.length !== 1 || archives[0] === undefined) {
    throw new Error(
      `Expected exactly one downloaded .tgz chart archive in ${tempDir}, found ${String(archives.length)}`,
    );
  }
  return path.join(tempDir, archives[0].name);
}

/**
 * Download a chart into an isolated temporary directory and read its values,
 * optional JSON schema, and YAML documentation comments. The caller's Helm
 * repository configuration is never modified.
 *
 * When `expectedDigest` is provided (for HTTPS-only charts), the `.tgz` is
 * downloaded without untarring, its SHA-256 is verified fail-closed, and only
 * verified bytes are extracted.
 */
export async function fetchHelmChart(
  chart: ChartInfo & { digest?: string },
  options: FetchHelmChartOptions = {},
): Promise<FetchedHelmChart> {
  const expectedDigest = options.expectedDigest ?? chart.digest;
  const tempDir = await mkdtemp(path.join(tmpdir(), "helm-types-"));
  try {
    const chartReference =
      chart.oci === true
        ? `oci://${chart.repoUrl}/${chart.chartName}`
        : chart.chartName;
    const pullArgs = [
      "pull",
      chartReference,
      "--version",
      chart.version,
      "--destination",
      tempDir,
    ];
    if (expectedDigest === undefined) {
      pullArgs.push("--untar");
    }
    if (chart.oci !== true) {
      pullArgs.push("--repo", chart.repoUrl);
    }
    await runCommand("helm", pullArgs);

    if (expectedDigest !== undefined) {
      const archivePath = await findDownloadedArchive(tempDir);
      const archiveBytes = await readFile(archivePath);
      verifyChartArchiveDigest(
        archiveBytes,
        expectedDigest,
        `${chart.name}@${chart.version}`,
      );
      await runCommand("tar", ["-xzf", archivePath, "-C", tempDir]);
    }

    const chartDir = await resolveUntarredChartDir(tempDir, chart.chartName);
    const valuesPath = path.join(chartDir, "values.yaml");
    const valuesContent = await readFile(valuesPath, "utf8");
    const yamlComments = parseYAMLComments(valuesContent);
    const parsedValues: unknown = yamlParse(valuesContent);
    const values = HelmValueSchema.parse(parsedValues);
    const schema = await loadJsonSchema(chartDir);

    return { values, schema, yamlComments };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
