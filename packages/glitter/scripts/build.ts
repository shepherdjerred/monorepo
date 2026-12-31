#!/usr/bin/env bun

import {
  GLITTER_CONTEXT_DEFAULT_BUCKET,
  GLITTER_CONTEXT_DEFAULT_ENDPOINT,
  GLITTER_CONTEXT_DEFAULT_PREFIX,
  GLITTER_CONTEXT_DEFAULT_REGION,
  loadGlitterGraphFromS3,
  resolveGlitterContextS3ConfigFromEnv,
  type GlitterContextS3Config,
  type GlitterGraphBundle,
} from "@shepherdjerred/glitter-context";
import { loadSyntheticGlitterGraph } from "@shepherdjerred/glitter-context/fixtures";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";

type ContextSourceMode = "s3" | "fixture" | "external";

const packageRoot = new URL("..", import.meta.url);
const publicRoot = new URL("public/", packageRoot);
const distRoot = new URL("dist/", packageRoot);

const AwsExportCredentialsSchema = z.object({
  AccessKeyId: z.string().min(1),
  SecretAccessKey: z.string().min(1),
  SessionToken: z.string().min(1).optional(),
});

const MODE_FLAGS: ReadonlyMap<string, ContextSourceMode> = new Map([
  ["--s3", "s3"],
  ["--fixture", "fixture"],
  ["--skip-context-data", "external"],
]);

function resolveEnvMode(): ContextSourceMode {
  const envMode = Bun.env["GLITTER_CONTEXT_SOURCE"];
  if (envMode === "fixture" || envMode === "external" || envMode === "s3") {
    return envMode;
  }
  if (envMode !== undefined && envMode !== "") {
    throw new Error(
      `Invalid GLITTER_CONTEXT_SOURCE=${envMode} (expected s3, fixture, or external)`,
    );
  }
  return "s3";
}

function parseBuildArgs(argv: readonly string[]): {
  mode: ContextSourceMode;
  profile: string | undefined;
} {
  let mode: ContextSourceMode | undefined;
  let profile: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    const flaggedMode = MODE_FLAGS.get(arg);
    if (flaggedMode !== undefined) {
      mode = flaggedMode;
      continue;
    }
    if (arg === "--profile") {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error("--profile requires a value");
      }
      profile = next;
      index += 1;
      continue;
    }
    if (arg.startsWith("--profile=")) {
      profile = arg.slice("--profile=".length);
      continue;
    }
    throw new Error(
      `Unknown argument: ${arg} (expected --s3, --fixture, --skip-context-data, or --profile <name>)`,
    );
  }

  return {
    mode: mode ?? resolveEnvMode(),
    profile: profile ?? Bun.env["AWS_PROFILE"],
  };
}

function runAwsCli(args: readonly string[]): string {
  const result = Bun.spawnSync(["aws", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `aws ${args.join(" ")} failed (exit ${String(result.exitCode)}): ${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString().trim();
}

function resolveS3ConfigFromProfile(profile: string): GlitterContextS3Config {
  const credentialsJson = runAwsCli([
    "configure",
    "export-credentials",
    "--profile",
    profile,
    "--format",
    "process",
  ]);
  const credentials = AwsExportCredentialsSchema.parse(
    JSON.parse(credentialsJson),
  );
  let endpoint =
    Bun.env["GLITTER_CONTEXT_S3_ENDPOINT"] ??
    Bun.env["DISCORD_ARCHIVE_S3_ENDPOINT"];
  if (endpoint === undefined || endpoint === "") {
    try {
      const configured = runAwsCli([
        "configure",
        "get",
        "endpoint_url",
        "--profile",
        profile,
      ]);
      if (configured.length > 0) {
        endpoint = configured;
      }
    } catch {
      endpoint = GLITTER_CONTEXT_DEFAULT_ENDPOINT;
    }
  }
  return {
    endpoint: endpoint ?? GLITTER_CONTEXT_DEFAULT_ENDPOINT,
    bucket:
      Bun.env["GLITTER_CONTEXT_S3_BUCKET"] ??
      Bun.env["GLITTER_CORPUS_S3_BUCKET"] ??
      GLITTER_CONTEXT_DEFAULT_BUCKET,
    prefix:
      Bun.env["GLITTER_CONTEXT_S3_PREFIX"] ?? GLITTER_CONTEXT_DEFAULT_PREFIX,
    region:
      Bun.env["GLITTER_CONTEXT_S3_REGION"] ??
      Bun.env["AWS_REGION"] ??
      GLITTER_CONTEXT_DEFAULT_REGION,
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    ...(credentials.SessionToken === undefined
      ? {}
      : { sessionToken: credentials.SessionToken }),
    forcePathStyle: true,
  };
}

async function loadGraphData(
  mode: ContextSourceMode,
  profile: string | undefined,
): Promise<GlitterGraphBundle | undefined> {
  if (mode === "external") {
    return undefined;
  }
  if (mode === "fixture") {
    return await loadSyntheticGlitterGraph();
  }
  let config: GlitterContextS3Config;
  try {
    config = resolveGlitterContextS3ConfigFromEnv();
  } catch (envError: unknown) {
    if (profile === undefined || profile.trim().length === 0) {
      throw envError;
    }
    config = resolveS3ConfigFromProfile(profile.trim());
  }
  return await loadGlitterGraphFromS3(config);
}

const { mode, profile } = parseBuildArgs(Bun.argv.slice(2));
const graph = await loadGraphData(mode, profile);

const browser = await Bun.build({
  entrypoints: [fileURLToPath(new URL("browser-errors.ts", import.meta.url))],
  outdir: fileURLToPath(new URL("dist/", packageRoot)),
  target: "browser",
  naming: "errors.js",
  define: {
    TURBO_HASH: JSON.stringify(Bun.env["TURBO_HASH"] ?? ""),
  },
});
if (!browser.success) {
  throw new AggregateError(browser.logs, "Browser reporting build failed");
}

await Bun.write(
  new URL("index.html", distRoot),
  await Bun.file(new URL("index.html", publicRoot)).text(),
);
await Bun.write(
  new URL("link-layout.js", distRoot),
  await Bun.file(new URL("link-layout.js", publicRoot)).text(),
);

const contextDataUrl = new URL("context-data.js", distRoot);
if (graph === undefined) {
  await rm(fileURLToPath(contextDataUrl), { force: true });
} else {
  const contextScript = `globalThis.GLITTER_CONTEXT = Object.freeze(${JSON.stringify(
    {
      people: graph.people,
      relationships: graph.currentRelationships,
    },
  )});
`;
  await Bun.write(contextDataUrl, contextScript);
}
