import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { renovateTargetToVersion } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import path from "node:path";
import { z } from "zod";

const deps = z.record(z.string(), z.string());
const sections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
const Manifest = z.object({
  name: z.string().optional(),
  dependencies: deps.optional(),
  devDependencies: deps.optional(),
  optionalDependencies: deps.optional(),
  peerDependencies: deps.optional(),
  catalog: deps.optional(),
  catalogs: z.record(z.string(), deps).optional(),
  overrides: deps.optional(),
});
type Manifest = z.infer<typeof Manifest>;
const Lock = Manifest.extend({
  lockfileVersion: z.literal([1, 2, 3]),
  // Bun v3 serializes version-qualified overrides as { ".": version }.
  overrides: z
    .record(
      z.string(),
      z.union([z.string(), z.strictObject({ ".": z.string() })]),
    )
    .optional(),
  workspaces: z.record(z.string(), Manifest),
  packages: z.record(z.string(), z.tuple([z.string()]).rest(z.unknown())),
});
type Lock = z.infer<typeof Lock>;

function catalogRange(
  source: Pick<Manifest, "catalog" | "catalogs">,
  name: string,
  spec: string,
) {
  const key = spec.slice("catalog:".length);
  return (key === "" ? source.catalog : source.catalogs?.[key])?.[name];
}

function checkRange(target: RenovateTarget, range: string | undefined) {
  const version = renovateTargetToVersion(target);
  const prefix = `npm:${target.lookupName ?? target.packageName}@`;
  const normalized =
    range?.startsWith(prefix) === true ? range.slice(prefix.length) : range;
  if (normalized === undefined || !Bun.semver.satisfies(version, normalized)) {
    return [`declaration ${range ?? "missing"} does not admit ${version}`];
  }
  return [];
}

function checkResolution(lock: Lock, key: string, target: RenovateTarget) {
  const item = lock.packages[key];
  const expected = `${target.lookupName ?? target.packageName}@${renovateTargetToVersion(target)}`;
  if (item?.[0] !== expected)
    return [
      `${key} resolves to ${item?.[0] ?? "nothing"}, expected ${expected}`,
    ];
  return target.digest !== null && item[3] !== target.digest
    ? [`${key} integrity differs`]
    : [];
}

function checkOverride(lock: Lock, root: Manifest, target: RenovateTarget) {
  const name = target.packageName;
  const range = root.overrides?.[name];
  const keys = Object.keys(lock.packages).filter(
    (key) => key === name || key.endsWith(`/${name}`),
  );
  return [
    ...checkRange(target, range),
    ...(lock.overrides?.[name] === range
      ? []
      : ["override differs in bun.lock"]),
    ...(keys.length === 0
      ? ["missing overridden dependency"]
      : keys.flatMap((key) => checkResolution(lock, key, target))),
  ];
}

type Project = {
  lock: Lock;
  root: Manifest;
  manifest: (dir: string) => Promise<Manifest>;
};

function resolutionKey(lock: Lock, dir: string, name: string) {
  const workspace = lock.workspaces[dir]?.name;
  if (workspace === undefined || dir === "") return name;
  const key = `${workspace}/${name}`;
  return Object.hasOwn(lock.packages, key) ? key : name;
}

async function checkWorkspace(
  project: Project,
  dir: string,
  target: RenovateTarget,
) {
  const { lock, root, manifest } = project;
  const workspace = lock.workspaces[dir];
  const source = await manifest(dir);
  if (workspace === undefined || workspace.name !== source.name)
    return ["workspace missing or renamed in bun.lock"];
  const name = target.packageName;
  const section = sections.find((key) => source[key]?.[name] !== undefined);
  const spec = section === undefined ? undefined : source[section]?.[name];
  if (section === undefined || spec === undefined)
    return ["dependency missing from package.json"];
  if (workspace[section]?.[name] !== spec)
    return ["workspace declaration differs in bun.lock"];
  const range = spec.startsWith("catalog:")
    ? catalogRange(root, name, spec)
    : spec;
  if (spec.startsWith("catalog:") && catalogRange(lock, name, spec) !== range)
    return ["catalog differs in bun.lock"];
  const key = resolutionKey(lock, dir, name);
  return [...checkRange(target, range), ...checkResolution(lock, key, target)];
}

async function checkCatalog(project: Project, target: RenovateTarget) {
  const { lock, root } = project;
  const name = target.packageName;
  const consumers = Object.entries(lock.workspaces).filter(([, workspace]) =>
    sections.some((key) => workspace[key]?.[name] === "catalog:"),
  );
  const problems = await Promise.all(
    consumers.map(async ([dir]) => {
      const issues = await checkWorkspace(project, dir, target);
      return issues.map((issue) => `${dir}: ${issue}`);
    }),
  );
  return [
    ...checkRange(target, root.catalog?.[name]),
    ...(lock.catalog?.[name] === root.catalog?.[name]
      ? []
      : ["catalog differs in bun.lock"]),
    ...(consumers.length === 0
      ? ["no locked catalog consumers"]
      : problems.flat()),
  ];
}

export function bunVerifier(
  read: (file: string) => Promise<string | undefined>,
) {
  const projects = new Map<string, Project>();
  return async (target: RenovateTarget) => {
    let dir = path.dirname(target.filePath);
    while (
      dir !== "." &&
      (await read(path.join(dir, "bun.lock"))) === undefined
    )
      dir = path.dirname(dir);
    let project = projects.get(dir);
    if (project === undefined) {
      const contents = await read(path.join(dir, "bun.lock"));
      if (contents === undefined) return ["missing bun.lock"];
      const manifest = async (workspace: string) => {
        const file = path.join(dir, workspace, "package.json");
        const text = await read(file);
        if (text === undefined) throw new Error(`Missing ${file}`);
        return Manifest.parse(Bun.JSONC.parse(text));
      };
      project = {
        lock: Lock.parse(Bun.JSONC.parse(contents)),
        root: await manifest(""),
        manifest,
      };
      projects.set(dir, project);
    }
    if (target.manager === "custom.jsonata")
      return checkCatalog(project, target);
    const workspace = path.relative(dir, path.dirname(target.filePath));
    if (
      workspace === "" &&
      project.root.overrides?.[target.packageName] !== undefined
    ) {
      return checkOverride(project.lock, project.root, target);
    }
    return checkWorkspace(project, workspace, target);
  };
}
