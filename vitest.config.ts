import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { env } from "node:process";

const defaultTestInclude = ["**/*.{test,spec}.?(c|m)[jt]s?(x)"];
// Browser-mode files need Chromium; `test:browser` runs them through
// vitest.browser.config.ts.
const defaultTestExclude = [
  "**/node_modules/**",
  "**/.git/**",
  "**/.claude/worktrees/**",
  "**/.codex/**",
  "**/*.browser.test.?(c|m)[jt]s?(x)",
];

const defaultRepositoryRoot = import.meta.dirname;

// A busy CI pod can pause a healthy test for longer than Vitest's 5 s test and
// 10 s hook limits, which stay in force everywhere else.
const CI_TIME_LIMITS = { testTimeout: 15_000, hookTimeout: 30_000 };

function sanitizeWorkspaceCacheSlug(workspacePath: string): string {
  if (workspacePath === "" || workspacePath === ".") return "root";
  const normalized = workspacePath
    .replaceAll("..", "up")
    .replaceAll(/[^\w.-]+/gu, "__")
    .replaceAll(/^[._]+|[._]+$/gu, "");
  return normalized === "" ? "root" : normalized;
}

function resolveVitestPackageRealpath(
  workspaceDir: string,
  repoDir: string,
): string {
  for (const candidateRoot of [workspaceDir, repoDir]) {
    try {
      return realpathSync(
        path.join(candidateRoot, "node_modules", "vitest", "package.json"),
      );
    } catch {
      // Fall back to repositoryRoot when invoked from a directory without direct vitest symlink.
    }
  }
  return "unresolved";
}

function readDirectoryMtimeToken(directory: string): string {
  try {
    return String(Math.trunc(statSync(directory).mtimeMs));
  } catch {
    return "missing";
  }
}

function currentRuntimeIdentifier(): string {
  return Object.hasOwn(process.versions, "bun")
    ? `bun-${process.versions.bun}`
    : `node-${process.versions.node}`;
}

type VitestConfigTestOverrides = {
  readonly repositoryRoot: string;
  readonly workspaceRoot: string;
  readonly tier?: string | undefined;
  readonly group?: string | undefined;
  readonly runtime?: string | undefined;
  readonly ci?: string | undefined;
  readonly tempDir?: string | undefined;
  readonly resolveVitestRealpath?: (() => string) | undefined;
  readonly readDirMtime?: ((directory: string) => string) | undefined;
};

type ViteConfigEnvLike = {
  readonly mode?: string | undefined;
  readonly command?: string | undefined;
};

function resolveVitestCachePaths(options: VitestConfigTestOverrides): {
  readonly cacheDir: string;
  readonly fsModuleCachePath: string;
} {
  const relativeWorkspace = path
    .relative(options.repositoryRoot, options.workspaceRoot)
    .split(path.sep)
    .join("/");
  const tier = options.tier ?? "default";
  const group = options.group ?? "";
  const runtime = options.runtime ?? currentRuntimeIdentifier();
  const readMtime = options.readDirMtime ?? readDirectoryMtimeToken;
  const vitestRealpath =
    options.resolveVitestRealpath?.() ??
    resolveVitestPackageRealpath(options.workspaceRoot, options.repositoryRoot);

  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        workspace: relativeWorkspace,
        tier,
        group,
        runtime,
        vitestRealpath,
        bunStoreMtime: readMtime(
          path.join(options.repositoryRoot, "node_modules", ".bun"),
        ),
        workspaceNodeModulesMtime: readMtime(
          path.join(options.workspaceRoot, "node_modules"),
        ),
      }),
    )
    .digest("hex")
    .slice(0, 16);

  const workspaceSlug = sanitizeWorkspaceCacheSlug(relativeWorkspace);
  const tierSlug = sanitizeWorkspaceCacheSlug(tier);
  // Vitest's transformed-module cache defaults to node_modules/.vitest-cache,
  // ~240 MB per verify written to the CI workspace volume. CI's TMPDIR is
  // disposable scratch (tmpfs in verify), so moving the per-workspace cache
  // root there avoids workspace-volume churn while keeping local caches persistent.
  const cacheRoot =
    (options.ci ?? "") === ""
      ? path.join(options.repositoryRoot, "node_modules", ".vitest-cache")
      : path.join(options.tempDir ?? tmpdir(), "vitest-cache");
  const baseDirectory = path.join(
    cacheRoot,
    `${workspaceSlug}-${tierSlug}-${digest}`,
  );
  return {
    cacheDir: path.join(baseDirectory, "vite"),
    fsModuleCachePath: path.join(baseDirectory, "fs-module-cache"),
  };
}

function positiveInteger(name: string, fallback: number): number {
  const parsed = Number(env[name] ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer: ${String(env[name])}`);
  }
  return parsed;
}

// fast-check runs per property: 100 in the ci tier, 10,000 in the extended
// tier; FC_NUM_RUNS overrides both.
function propertyRuns(tier = env["CI_TEST_TIER"]): string {
  const runs = tier === "extended" ? 10_000 : 100;
  return String(positiveInteger("FC_NUM_RUNS", runs));
}

// Configures fast-check inside each `*.property.test.ts` file, so a workspace
// needs no setup file and no other test imports fast-check.
const propertyRunsPlugin = {
  name: "property-runs",
  transform(code: string, id: string) {
    if (!/\.property\.test\.[cm]?[jt]sx?$/u.test(id)) return;
    return `import __fc from "fast-check"; __fc.configureGlobal({ numRuns: Number(process.env["FC_NUM_RUNS"]) }); ${code}`;
  },
};

const IMPORT_META_PREFIX = "import.meta.";
const CHAR_SLASH = 47;
const CHAR_STAR = 42;
const CHAR_DOUBLE_QUOTE = 34;
const CHAR_SINGLE_QUOTE = 39;
const CHAR_BACKTICK = 96;
const CHAR_BACKSLASH = 92;
const CHAR_LOWER_I = 105;

function isAsciiWordChar(charCode: number | undefined): boolean {
  if (charCode === undefined) return false;
  return (
    (charCode >= 48 && charCode <= 57) ||
    (charCode >= 65 && charCode <= 90) ||
    charCode === 95 ||
    (charCode >= 97 && charCode <= 122)
  );
}

function matchBunImportMetaProperty(
  code: string,
  index: number,
  directory: string,
  filePath: string,
): { readonly length: number; readonly replacement: string } | undefined {
  if (!code.startsWith(IMPORT_META_PREFIX, index)) return undefined;
  const propStart = index + IMPORT_META_PREFIX.length;
  const candidates: readonly (readonly [string, string])[] = [
    ["dirname", directory],
    ["dir", directory],
    ["path", filePath],
  ];
  for (const [prop, replacement] of candidates) {
    if (
      code.startsWith(prop, propStart) &&
      !isAsciiWordChar(code.codePointAt(propStart + prop.length))
    ) {
      return { length: IMPORT_META_PREFIX.length + prop.length, replacement };
    }
  }
  return undefined;
}

function skipQuotedLiteral(
  code: string,
  startIndex: number,
  quoteCode: number,
): number {
  let index = startIndex + 1;
  while (index < code.length) {
    const current = code.codePointAt(index);
    index += 1;
    if (current === CHAR_BACKSLASH) {
      index += 1;
    } else if (current === quoteCode) {
      break;
    }
  }
  return index;
}

function skipComment(code: string, index: number): number | undefined {
  const next = code.codePointAt(index + 1);
  if (next === CHAR_SLASH) {
    const newlineIndex = code.indexOf("\n", index + 2);
    return newlineIndex === -1 ? code.length : newlineIndex + 1;
  }
  if (next === CHAR_STAR) {
    const endIndex = code.indexOf("*/", index + 2);
    return endIndex === -1 ? code.length : endIndex + 2;
  }
  return undefined;
}

function replaceBunImportMetaDir(code: string, filename: string): string {
  const directory = JSON.stringify(path.dirname(filename));
  const filePath = JSON.stringify(filename);
  if (code.includes("${import.meta.")) {
    code = code.replaceAll(
      /\$\{import\.meta\.(?:dirname|dir)\}/g,
      () => `\${${directory}}`,
    );
    code = code.replaceAll(
      `\${${IMPORT_META_PREFIX}path}`,
      () => `\${${filePath}}`,
    );
  }

  const parts: string[] = [];
  let chunkStart = 0;
  let index = 0;
  const length = code.length;

  while (index < length) {
    const charCode = code.codePointAt(index);
    if (charCode === undefined) break;
    switch (charCode) {
      case CHAR_SLASH: {
        const afterComment = skipComment(code, index);
        if (afterComment !== undefined) {
          index = afterComment;
          continue;
        }
        break;
      }
      case CHAR_DOUBLE_QUOTE:
      case CHAR_SINGLE_QUOTE:
      case CHAR_BACKTICK: {
        index = skipQuotedLiteral(code, index, charCode);
        continue;
      }
      case CHAR_LOWER_I: {
        const matched = matchBunImportMetaProperty(
          code,
          index,
          directory,
          filePath,
        );
        if (matched !== undefined) {
          parts.push(code.slice(chunkStart, index), matched.replacement);
          index += matched.length;
          chunkStart = index;
          continue;
        }
        break;
      }
      default:
        break;
    }
    index += 1;
  }

  if (parts.length === 0) return code;
  parts.push(code.slice(chunkStart));
  return parts.join("");
}

function createVitestConfig(
  overridesOrConfigEnv?: VitestConfigTestOverrides | ViteConfigEnvLike,
) {
  const custom =
    overridesOrConfigEnv !== undefined &&
    "repositoryRoot" in overridesOrConfigEnv
      ? overridesOrConfigEnv
      : undefined;
  const options: VitestConfigTestOverrides = custom ?? {
    repositoryRoot: defaultRepositoryRoot,
    workspaceRoot: process.cwd(),
    tier: env["CI_TEST_TIER"],
    group: env["CI_TEST_GROUP"],
    ci: env["CI"],
  };
  const { repositoryRoot, workspaceRoot } = options;
  const workspace = path
    .relative(repositoryRoot, workspaceRoot)
    .split(path.sep)
    .join("/");

  const cachePaths = resolveVitestCachePaths(options);

  const setupFilesByWorkspace: Readonly<Record<string, readonly string[]>> = {
    "packages/streambot": [path.join(workspaceRoot, "test/setup.ts")],
    "packages/cooklang-for-obsidian": [
      path.join(workspaceRoot, "test/setup.ts"),
    ],
    "packages/scout-for-lol": [
      path.join(workspaceRoot, "packages/backend/test-setup.ts"),
    ],
    "packages/scout-for-lol/packages/backend": [
      path.join(workspaceRoot, "test-setup.ts"),
    ],
    "packages/temporal": [path.join(workspaceRoot, "test-setup.ts")],
  };
  const setupFiles = [...(setupFilesByWorkspace[workspace] ?? [])];

  const scoutExclusions = [
    "**/generated/**",
    "**/*.test.ts",
    "**/*.integration.test.ts",
    "**/node_modules/**",
    "**/__tests__/**",
  ];
  const coverageExclusions =
    workspace === "packages/scout-for-lol"
      ? [
          ...scoutExclusions,
          "**/dist/**",
          // Scope this to Scout's package tree: CI checks out the
          // repository below /workspace/build, so an unanchored **/build/**
          // excludes every source file and produces an empty coverage report.
          path.join(workspaceRoot, "packages", "**", "build", "**"),
        ]
      : workspace === "packages/scout-for-lol/packages/backend"
        ? scoutExclusions
        : ["**/node_modules/**"];

  // Scout's branded-types suite runs outside Vitest.
  const brandedTypesSuite = new Map([
    ["packages/scout-for-lol", "packages/backend/scripts"],
    ["packages/scout-for-lol/packages/backend", "scripts"],
  ]).get(workspace);

  return {
    root: workspaceRoot,
    cacheDir: cachePaths.cacheDir,
    resolve: {
      alias:
        workspace === "packages/homelab/src/cdk8s"
          ? {
              "@shepherdjerred/homelab/cdk8s": workspaceRoot,
              "@shepherdjerred/homelab/scripts": path.join(
                repositoryRoot,
                "packages/homelab/scripts",
              ),
              "@shepherdjerred/monorepo/config": path.join(
                repositoryRoot,
                "config",
              ),
            }
          : {},
    },
    plugins: [
      propertyRunsPlugin,
      {
        name: "bun-import-meta",
        transform(code: string, id: string) {
          if (
            !/import\.meta\.(?:dirname|dir|path)\b/u.test(code) ||
            id.startsWith("\0")
          ) {
            return;
          }
          const filename = id.split("?", 1)[0];
          if (filename === undefined) return;
          return replaceBunImportMetaDir(code, filename);
        },
      },
      {
        name: "raw-text",
        enforce: "pre",
        async load(id: string) {
          if (
            id.endsWith(".txt") ||
            id.endsWith("/server/owned/plugins/TheStorm/seasonal.yml") ||
            id.includes("/asciinema-player/dist/bundle/asciinema-player.")
          ) {
            return `export default ${JSON.stringify(await readFile(id, "utf8"))};`;
          }
        },
      },
    ],
    test: {
      env: { TZ: "UTC", FC_NUM_RUNS: propertyRuns(options.tier) },
      pool: "forks",
      fsModuleCachePath: cachePaths.fsModuleCachePath,
      ...((options.ci ?? "") === "" ? {} : CI_TIME_LIMITS),
      // Verify runs several package tasks at once on a 12-CPU pod and sets
      // CI_VITEST_MAX_WORKERS so nested worker pools cannot oversubscribe it.
      maxWorkers: positiveInteger("CI_VITEST_MAX_WORKERS", 4),
      exclude: [
        ...defaultTestExclude,
        // Globs, so forward slashes: `path.join` gives backslashes on Windows,
        // which a glob reads as escapes, and the file is then collected anyway.
        ...(brandedTypesSuite === undefined
          ? []
          : [
              path
                .join(workspaceRoot, brandedTypesSuite, "branded-types.test.ts")
                .split(path.sep)
                .join("/"),
            ]),
      ],
      setupFiles,
      ...(workspace === "packages/tracker" ||
      workspace === "packages/temporal" ||
      workspace === "packages/scout-for-lol/packages/temporal"
        ? { globalSetup: [path.join(workspaceRoot, "vitest.global-setup.ts")] }
        : {}),
      ...(workspace === "scripts"
        ? {
            include: [
              ...defaultTestInclude,
              "../ci/scripts/**/*.{test,spec}.?(c|m)[jt]s?(x)",
              // Qualified image reuse depends on the canonical ownership index
              // and on the registry that names each build's owner.
              "../packages/ops-model/src/catalog.test.ts",
              "../packages/ops-model/src/delivery-catalog/publication-owners.test.ts",
              // ...and on the catalog document's shape, which the registry reads.
              "../packages/ops-model/src/catalog-document.test.ts",
            ],
          }
        : {}),
      ...(workspace === "packages/toolkit"
        ? { server: { deps: { inline: ["asciinema-player"] } } }
        : {}),
      deps: {
        // Vitest applies Node-style CJS interop to genuine ESM modules.
        // Bun exposes a present-but-undefined __esModule export, so the default
        // wrapper drops named exports such as Zod's `z` and httpbis in
        // http-message-signatures. Bun can load both ESM and CJS directly;
        // keep that Node-only wrapper disabled (verified still needed in 5.1.2).
        interopDefault: false,
      },
      coverage: {
        provider: "istanbul",
        reporter: ["text", "lcovonly"],
        // These suites exercise source outside their project roots: docs-site
        // imports sibling Scout data, while root-scripts owns the CI scripts.
        allowExternal:
          workspace === "packages/scout-for-lol/packages/docs-site" ||
          workspace === "scripts",
        exclude: coverageExclusions,
        // No per-process threshold: a CI step runs one shard or group, so
        // its figure covers part of a suite. Workspaces in
        // .coverage-baseline.json are gated on their merged report by
        // scripts/tools/coverage-ratchet.ts instead.
      },
    },
  };
}

const defaultVitestConfig = Object.assign(
  createVitestConfig({
    mode: env.NODE_ENV ?? "test",
    command: "serve",
  }),
  { createVitestConfig, replaceBunImportMetaDir },
);

export default defaultVitestConfig;
