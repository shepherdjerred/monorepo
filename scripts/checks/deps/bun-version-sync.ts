import { z } from "zod";
import { run } from "../../lib/run.ts";
import {
  readWorkspacePatterns,
  workspaceDirectories,
} from "./check-floating-deps.ts";

const dotfiles = "packages/dotfiles/private_dot_config/mise/config.toml";
const publish = ".github/workflows/npm-publish.yml";
const compiler = "packages/toolkit/scripts/install-build.ts";
const template = "scripts/misc/new-service/env.ts";
const manifest = z.record(z.string(), z.unknown());
const dependencies = z.record(z.string(), z.string());
const bunVersion = z.object({ tools: z.object({ bun: z.string() }) });
const bunLock = z.object({
  tools: z.object({
    bun: z.array(z.object({ version: z.string() })).length(1),
  }),
});

function rootPins(pkg: Record<string, unknown>) {
  const manager = z.string().parse(pkg["packageManager"]);
  const result: [string, string][] = [
    [
      "packageManager",
      manager.startsWith("bun@") ? manager.slice(4) : "missing Bun",
    ],
  ];
  for (const key of Object.keys(
    dependencies.parse(pkg["patchedDependencies"] ?? {}),
  )) {
    if (key.startsWith("bun-types@"))
      result.push(["bun-types patch", key.slice("bun-types@".length)]);
  }
  return result;
}

function manifestPins(file: string, text: string) {
  const pkg = manifest.parse(JSON.parse(text));
  const pins: [string, string][] = file === "package.json" ? rootPins(pkg) : [];
  for (const section of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    if (pkg[section] === undefined) continue;
    const entries = dependencies.parse(pkg[section]);
    for (const name of ["@types/bun", "bun-types"]) {
      const version = entries[name];
      if (version !== undefined) pins.push([name, version]);
    }
  }
  return pins;
}

function imagePins(text: string): [string, string][] {
  const pins: [string, string][] = [];
  for (const match of text.matchAll(
    /^\s*["']?FROM\s+(?:--platform=\S+\s+)?(?:docker\.io\/)?oven\/bun(?::([^\s@"']+))?(?=[\s@"']|$)/gimu,
  )) {
    pins.push(["oven/bun", (match[1] ?? "untagged").replace(/-slim$/u, "")]);
  }
  return pins;
}

function readPins(file: string, text: string): [string, string][] {
  if (file.endsWith("package.json")) return manifestPins(file, text);
  if (file === dotfiles)
    return [["bun", bunVersion.parse(Bun.TOML.parse(text)).tools.bun]];
  if (file === "mise.lock")
    return [
      [
        "bun",
        bunLock.parse(Bun.TOML.parse(text)).tools.bun[0]?.version ?? "missing",
      ],
    ];
  if (file === publish)
    return [
      [
        "bun-version",
        /^\s*bun-version:\s*["']?([^\s"']+)/mu.exec(text)?.[1] ?? "missing",
      ],
    ];
  if (file === compiler)
    return [
      [
        "launcher compiler",
        /WINDOWS_LAUNCHER_COMPILER\s*=\s*["']bun@([^"']+)/u.exec(text)?.[1] ??
          "missing",
      ],
    ];
  if (file !== template && file.endsWith(".ts")) {
    return [...text.matchAll(/"@types\/bun":\s*"([^"]+)"/gu)].map((m) => [
      "@types/bun template",
      m[1] ?? "missing",
    ]);
  }
  return imagePins(text);
}

export function bunPinViolations(file: string, text: string, expected: string) {
  return readPins(file, text).flatMap(([source, actual]) =>
    actual === expected
      ? []
      : [
          {
            file,
            message: `${source} ${actual} does not match .mise.toml bun ${expected}`,
          },
        ],
  );
}

export async function checkBunPins(root: string, expected: string) {
  const read = (file: string) => Bun.file(`${root}/${file}`).text();
  const pkg = await read("package.json");
  const directories = await workspaceDirectories(
    root,
    readWorkspacePatterns(pkg),
  );
  // Use tracked files so locally generated images and fixtures cannot change the gate.
  const tracked = await run(
    ["git", "ls-files", "-z", "--", "packages/*Dockerfile", "ci/*Dockerfile"],
    { cwd: root, capture: true, secret: true },
  );
  const files = [
    "mise.lock",
    dotfiles,
    publish,
    compiler,
    template,
    "scripts/misc/migration-core.ts",
    "scripts/misc/new-service-console.ts",
    "scripts/misc/new-service-files.ts",
    "scripts/misc/new-service-rust.ts",
    ...directories.map((dir) => `${dir}/package.json`),
    ...tracked.stdout.split("\0").filter(Boolean),
  ];
  const results = await Promise.all(
    files.map(async (file) =>
      bunPinViolations(file, await read(file), expected),
    ),
  );
  return [
    ...bunPinViolations("package.json", pkg, expected),
    ...results.flat(),
  ];
}
