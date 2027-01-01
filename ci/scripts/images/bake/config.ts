import { isDeepStrictEqual } from "node:util";
import {
  IMAGE_TARGET_REGISTRY,
  INFRASTRUCTURE_IMAGE_TARGETS,
} from "../image-targets.ts";

type BakeEnvironment = Readonly<Record<string, string | undefined>>;
type BakeTarget = {
  context?: string;
  contexts?: Readonly<Record<string, string>>;
  dockerfile?: string;
  target?: string;
  inherits?: string[];
  args?: Record<string, string>;
  tags?: string[];
  "cache-from"?: string[];
  "cache-to"?: string[];
  output?: string[];
  secret?: string[];
};

type BakeConfig = {
  group: Record<string, { targets: string[] }>;
  target: Record<string, BakeTarget>;
};

export const DEFAULT_BAKE_PATH = "docker-bake.json";

const applicationOverrides: Readonly<Record<string, BakeTarget>> = {
  arcade: {
    contexts: {
      "arcade-spaghetti": "target:_arcade-spaghetti",
      "arcade-dolphin": "target:_arcade-dolphin",
      "arcade-emerald-abi": "target:_arcade-emerald-abi",
    },
  },
  "temporal-worker": { dockerfile: "packages/temporal/Dockerfile" },
  "scout-for-lol": {
    dockerfile: "packages/scout-for-lol/packages/backend/Dockerfile",
  },
};

const infrastructureOverrides: Readonly<Record<string, BakeTarget>> = {
  "ha-custom-components": {
    contexts: {
      "apt-snapshot": "ci/scripts",
      "ha-patches": "packages/homelab/src/cdk8s/patches",
    },
  },
  "host-collectors": { contexts: { "apt-snapshot": "ci/scripts" } },
  redlib: { contexts: { "apt-snapshot": "ci/scripts" } },
  "glitter-boys-launcher": {
    context: "packages/glitter-boys-launcher",
    contexts: { "errors-rust": "packages/errors-rust" },
  },
  "velero-plugin": {
    contexts: { "errors-go": "packages/errors-go" },
  },
  "the-storm-server": {
    context: "packages/the-storm",
    dockerfile: "server/Dockerfile",
    contexts: {
      "storm-brain-contracts": "packages/storm-brain/contracts",
      "mc-harness-contracts": "packages/mc-harness/src/protocol",
      "livemap-ui": "target:_storm-livemap-ui",
    },
  },
};

export function renderBakeConfig(
  env: BakeEnvironment = {},
  applicationTargets: readonly string[] = Object.keys(IMAGE_TARGET_REGISTRY),
): BakeConfig {
  const registry = env["REGISTRY"] ?? "docker.io/shepherdjerred";
  const gitSha = env["GIT_SHA"] ?? "unknown";
  const candidateId = env["CANDIDATE_ID"] ?? gitSha;
  const pushImages = env["PUSH_IMAGES"] === "true";
  const caddyfile = env["CADDYFILE_SMOKE_PATH"] ?? "";
  const app = [...applicationTargets];
  const infra = [...INFRASTRUCTURE_IMAGE_TARGETS];

  function publishedTarget(name: string): BakeTarget {
    const cache = `type=registry,ref=${registry}/${name}:buildcache`;
    return {
      tags: [
        pushImages
          ? `${registry}/${name}:candidate-${candidateId}`
          : `${name}:dev`,
      ],
      "cache-from": [cache],
      // The persistent builder retains intermediate stages. Export final layers.
      "cache-to":
        env["PUSH_CACHE"] === "true"
          ? [`${cache},mode=min,image-manifest=true`]
          : [],
    };
  }

  const target: Record<string, BakeTarget> = {
    _app: {
      context: ".",
      target: "image",
      args: {
        VERSION: env["VERSION"] ?? "dev",
        GIT_SHA: gitSha,
        // A fixed epoch keeps the image and its layers reproducible.
        SOURCE_DATE_EPOCH: "1767225600",
      },
      output: pushImages ? ["type=image,rewrite-timestamp=true"] : [],
    },
    "_arcade-spaghetti": {
      context: ".",
      dockerfile: "packages/discord-plays-mario-kart/Dockerfile",
      target: "spaghetti-builder",
    },
    "_arcade-emerald-abi": {
      context: ".",
      dockerfile: "packages/discord-plays-pokemon/Dockerfile",
      target: "wasm-abi-test",
    },
    "_arcade-dolphin": {
      context: ".",
      dockerfile: "packages/arcade/runtimes/brawl/Dockerfile",
      target: "dolphin",
    },
    "_storm-livemap-ui": {
      context: ".",
      dockerfile: "packages/storm-livemap/Dockerfile",
      target: "dist",
    },
  };
  for (const name of app) {
    target[name] = {
      inherits: ["_app"],
      dockerfile: `packages/${name}/Dockerfile`,
      ...applicationOverrides[name],
      ...publishedTarget(name),
      ...(name === "scout-for-lol"
        ? { args: { CONTRACT_HASH: env["CONTRACT_HASH"] ?? "dev" } }
        : {}),
    };
  }
  for (const name of infra) {
    target[name] = {
      context: `packages/homelab/images/${name}`,
      target: "image",
      ...infrastructureOverrides[name],
      ...publishedTarget(name),
      ...(name === "caddy-s3proxy" && caddyfile !== ""
        ? { secret: [`id=caddyfile,src=${caddyfile}`] }
        : {}),
    };
  }
  return {
    group: {
      default: { targets: ["app", "infra"] },
      app: { targets: app },
      infra: { targets: infra },
    },
    target,
  };
}

const BAKE_JSON_PRINT_WIDTH = 80;

function formatJsonValue(
  value: unknown,
  indentLevel: number,
  linePrefixLength: number,
  hasTrailingComma: boolean,
): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const inline = `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;
    if (
      linePrefixLength + inline.length + (hasTrailingComma ? 1 : 0) <=
      BAKE_JSON_PRINT_WIDTH
    ) {
      return inline;
    }
    const childIndent = "  ".repeat(indentLevel + 1);
    const closeIndent = "  ".repeat(indentLevel);
    const lines = value.map(
      (item, index) =>
        `${childIndent}${formatJsonValue(item, indentLevel + 1, childIndent.length, index < value.length - 1)}`,
    );
    return `[\n${lines.join(",\n")}\n${closeIndent}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(
      ([, entryValue]) => entryValue !== undefined,
    );
    if (entries.length === 0) return "{}";
    const childIndent = "  ".repeat(indentLevel + 1);
    const closeIndent = "  ".repeat(indentLevel);
    const lines = entries.map(([key, entryValue], index) => {
      const prefix = `${childIndent}${JSON.stringify(key)}: `;
      const formatted = formatJsonValue(
        entryValue,
        indentLevel + 1,
        prefix.length,
        index < entries.length - 1,
      );
      return `${prefix}${formatted}`;
    });
    return `{\n${lines.join(",\n")}\n${closeIndent}}`;
  }
  return JSON.stringify(value);
}

export function serializeBakeConfig(config: BakeConfig): string {
  return `${formatJsonValue(config, 0, 0, false)}\n`;
}

type BakeConfigCliIO = {
  exists: () => Promise<boolean>;
  read: () => Promise<unknown>;
  write: (contents: string) => Promise<unknown>;
  stdout: (contents: string) => Promise<unknown>;
};

export async function runBakeConfigCli(
  args: readonly string[],
  env: BakeEnvironment,
  io: BakeConfigCliIO,
): Promise<void> {
  const [command = "", ...extra] = args;
  if (extra.length > 0)
    throw new Error("Expected exactly one Bake config mode");
  switch (command) {
    case "--write":
      await io.write(serializeBakeConfig(renderBakeConfig()));
      break;
    case "--check":
      if (
        !(await io.exists()) ||
        !isDeepStrictEqual(await io.read(), renderBakeConfig())
      ) {
        throw new Error(
          `${DEFAULT_BAKE_PATH} is stale. Run bun ci/scripts/images/bake/config.ts --write`,
        );
      }
      break;
    case "--stdout":
      await io.stdout(serializeBakeConfig(renderBakeConfig(env)));
      break;
    default:
      throw new Error("Expected --write, --check, or --stdout");
  }
}

if (import.meta.main) {
  const file = Bun.file(
    new URL(`../../../../${DEFAULT_BAKE_PATH}`, import.meta.url),
  );
  await runBakeConfigCli(Bun.argv.slice(2), Bun.env, {
    exists: () => file.exists(),
    read: () => file.json(),
    write: (contents) => Bun.write(file, contents),
    stdout: (contents) => Bun.stdout.write(contents),
  });
}
