import { z } from "zod";
import { isNoopScript } from "../misc/migration-core.ts";

/** Local verification may rename a package's build and test scripts. */
export function requiredScriptName(
  script: "build" | "test" | "lint" | "typecheck",
  localNames:
    | { build?: string | undefined; test?: string | undefined }
    | undefined,
): string {
  return script === "build" || script === "test"
    ? (localNames?.[script] ?? script)
    : script;
}

export const PackageTurboSchema = z
  .object({
    tasks: z
      .record(
        z.string(),
        z.object({ dependsOn: z.array(z.string()).optional() }).loose(),
      )
      .optional(),
  })
  .loose();

/**
 * A package may run lint or typecheck as separate cached chains: Turbo's
 * `<script>` is then a transit task with no package script, and every task it
 * depends on is the package's own `<script>:<part>` script doing real work.
 */
export async function satisfiedByTransitTask(
  root: string,
  directory: string,
  scripts: Readonly<Record<string, string>> | undefined,
  script: string,
): Promise<boolean> {
  if (script !== "lint" && script !== "typecheck") return false;
  if (scripts?.[script] !== undefined) return false;
  const file = Bun.file(`${root}/${directory}/turbo.json`);
  if (!(await file.exists())) return false;
  const turbo = PackageTurboSchema.parse(Bun.JSONC.parse(await file.text()));
  const dependsOn = turbo.tasks?.[script]?.dependsOn ?? [];
  return (
    dependsOn.length > 0 &&
    dependsOn.every((task) => {
      const command = scripts?.[task];
      return (
        task.startsWith(`${script}:`) &&
        command !== undefined &&
        !isNoopScript(command)
      );
    })
  );
}

// packages/swift-config is one SwiftLint YAML file: nothing to build, test, lint
// or typecheck. The trees that read it lint it.
export const complianceExemptions = new Set(
  `
packages/resume:test
packages/resume:lint
packages/resume:typecheck
packages/monarch:build
packages/llm-observability:build
packages/discord-plays-core:build
packages/tasks-for-obsidian:build
packages/starlight-karma-bot:build
packages/tasknotes-macos:build
packages/swift-config:build
packages/swift-config:test
packages/swift-config:lint
packages/swift-config:typecheck
packages/windows-cross-compiler:build
packages/code-review:build
packages/architecture:build
packages/console-audit:build
packages/cooklang-rich-preview:test
packages/cross-compilers-site:test
packages/stocks-sjer-red:test
packages/landing-pages:test
packages/discord-video-stream:lint
packages/discord-plays-mario-kart/packages/common:test
packages/discord-plays-pokemon/packages/common:test
packages/scout-for-lol/packages/data:build
packages/scout-for-lol/packages/report:build
packages/errors-swift:build
packages/errors-swift:test
packages/errors-swift:lint
packages/errors-swift:typecheck
packages/hkctl:build
packages/hkctl:test
packages/hkctl:typecheck
packages/macos-cross-compiler:build
packages/macos-cross-compiler:test
packages/macos-cross-compiler:typecheck
packages/macos-machine-vitals:build
packages/macos-machine-vitals:test
packages/macos-machine-vitals:lint
packages/macos-machine-vitals:typecheck
packages/release-tools:build
packages/temporal:build
packages/temporal-observability:build
packages/discord-plays-pokemon/packages/backend:build
packages/discord-plays-mario-kart/packages/backend:build
packages/homelab:build
packages/dotfiles:build
packages/dotfiles-windows:build
packages/dotfiles-windows:test
packages/dotfiles-windows:lint
packages/dotfiles-windows:typecheck
packages/discord-plays-mario-kart:build
packages/discord-plays-pokemon:build
packages/scout-for-lol:build
packages/scout-for-lol/packages/temporal:build
packages/scout-for-lol/packages/domain:build
`
    .trim()
    .split("\n"),
);

const requiredScripts = ["build", "test", "lint", "typecheck"] as const;

export async function collectRequiredScriptErrors(opts: {
  root: string;
  directory: string;
  scripts: Readonly<Record<string, string>> | undefined;
  scriptNames: Parameters<typeof requiredScriptName>[1];
  usedExemptions: Set<string>;
}): Promise<string[]> {
  const errors: string[] = [];
  for (const script of requiredScripts) {
    const scriptName = requiredScriptName(script, opts.scriptNames);
    const command = opts.scripts?.[scriptName];
    if (command !== undefined && !isNoopScript(command)) continue;
    if (
      await satisfiedByTransitTask(
        opts.root,
        opts.directory,
        opts.scripts,
        script,
      )
    ) {
      continue;
    }
    const key = `${opts.directory}:${script}`;
    if (complianceExemptions.has(key)) {
      opts.usedExemptions.add(key);
      continue;
    }
    errors.push(
      command === undefined
        ? `${opts.directory} missing ${scriptName} script`
        : `${opts.directory} has no-op stub ${scriptName} script: ${command}`,
    );
  }
  return errors;
}

/**
 * An exemption whose script now exists and does real work is stale; failing
 * on it keeps the list from silently outliving the gaps it once covered.
 */
export function staleExemptionErrors(
  workspaces: ReadonlyMap<string, unknown>,
  usedExemptions: ReadonlySet<string>,
): string[] {
  return [...complianceExemptions]
    .filter((key) => {
      const directory = key.slice(0, key.lastIndexOf(":"));
      return workspaces.has(directory) && !usedExemptions.has(key);
    })
    .map((key) => `stale compliance exemption ${key}: remove it from the list`);
}

/**
 * Workspaces whose lint scripts still pass an `oxlint-run` path list instead of
 * `.`. Shrink-only: convert a workspace, then delete its line. A listed
 * workspace that already lints `.` fails as stale.
 */
export const lintPathListAllowlist: ReadonlySet<string> = new Set();

/** oxlint-run flags whose value is the next argument rather than a target. */
const OXLINT_RUN_VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "--tsconfig",
  "-f",
  "--format",
  "--max-warnings",
]);

function lintScriptNameMatches(name: string): boolean {
  return /^(?:pre|post)?lint(?::|$)/.test(name);
}

function isLintFixScript(name: string): boolean {
  return name.endsWith(":fix");
}

function hasMaxWarningsZero(args: readonly string[]): boolean {
  let value: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg.startsWith("--max-warnings=")) {
      value = arg.slice("--max-warnings=".length);
    } else if (arg === "--max-warnings") {
      value = args[index + 1];
      index += 1;
    }
  }
  return value === "0";
}

/**
 * Every `oxlint-run` invocation in a workspace's `lint`, `prelint`, `postlint`
 * and `lint:*` scripts (excluding `*:fix`) must pass `--max-warnings=0` so
 * warnings fail lint instead of being silently ignored.
 */
export function collectLintMaxWarningsErrors(opts: {
  directory: string;
  scripts: Readonly<Record<string, string>> | undefined;
}): string[] {
  const { directory } = opts;
  const errors: string[] = [];
  for (const [name, command] of Object.entries(opts.scripts ?? {})) {
    if (!lintScriptNameMatches(name) || isLintFixScript(name)) continue;
    for (const args of oxlintRunInvocations(command)) {
      if (!hasMaxWarningsZero(args)) {
        errors.push(
          `${directory} ${name} script invokes oxlint-run without --max-warnings=0`,
        );
      }
    }
  }
  return errors;
}

/** The arguments of every `oxlint-run` invocation in a shell command. */
function oxlintRunInvocations(command: string): string[][] {
  const invocations: string[][] = [];
  for (const segment of command.split(/&&|\|\||;/)) {
    const tokens = segment.trim().split(/\s+/);
    const executable = tokens.findIndex((token) =>
      /(?:^|\/)oxlint-run(?:\.js)?$/.test(token),
    );
    if (executable !== -1) invocations.push(tokens.slice(executable + 1));
  }
  return invocations;
}

function oxlintRunTargets(args: readonly string[]): string[] {
  const targets: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (OXLINT_RUN_VALUE_FLAGS.has(arg)) index += 1;
    else if (!arg.startsWith("-")) targets.push(arg);
  }
  return targets;
}

/**
 * Every `oxlint-run` in a workspace's `lint`, `prelint`, `postlint` and
 * `lint:*` scripts must lint exactly `.`, so a new file is linted by default
 * instead of silently skipped. A parent workspace whose nested workspaces own
 * an `oxlint.config.ts` also needs `--disable-nested-config` (or an
 * `--ignore-pattern` that excludes them), because oxlint aborts on nested
 * type-aware configs. Workspaces in `allowlist` are exempt and fail once they
 * no longer need to be.
 */
export async function collectLintTargetErrors(opts: {
  root: string;
  directory: string;
  scripts: Readonly<Record<string, string>> | undefined;
  workspaces: Iterable<string>;
  allowlist?: ReadonlySet<string>;
}): Promise<string[]> {
  const { root, directory } = opts;
  const allowlist = opts.allowlist ?? lintPathListAllowlist;
  const nestedWorkspaces = [...opts.workspaces].filter((workspace) =>
    workspace.startsWith(`${directory}/`),
  );
  const nestedConfigs = await Promise.all(
    nestedWorkspaces.map((workspace) =>
      Bun.file(`${root}/${workspace}/oxlint.config.ts`).exists(),
    ),
  );
  const hasNestedConfig = nestedConfigs.some(Boolean);
  const errors: string[] = [];
  for (const [name, command] of Object.entries(opts.scripts ?? {})) {
    if (!lintScriptNameMatches(name)) continue;
    for (const args of oxlintRunInvocations(command)) {
      const targets = oxlintRunTargets(args);
      if (targets.length !== 1 || targets[0] !== ".") {
        errors.push(
          `${directory} ${name} script passes [${targets.join(", ")}] to oxlint-run: lint exactly "." so new files are linted by default`,
        );
      } else if (
        hasNestedConfig &&
        !args.some(
          (arg) =>
            arg === "--disable-nested-config" ||
            arg.startsWith("--ignore-pattern"),
        )
      ) {
        errors.push(
          `${directory} ${name} script lints "." in a workspace with nested oxlint configs: add --disable-nested-config`,
        );
      }
    }
  }
  if (!allowlist.has(directory)) return errors;
  return errors.length > 0
    ? []
    : [
        `stale lint path-list allowlist entry ${directory}: its oxlint-run targets are already "."; remove it from lintPathListAllowlist`,
      ];
}
