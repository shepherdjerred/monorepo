/**
 * Which commands CI runs in each workspace.
 *
 * Woodpecker runs the Turbo tasks named in `VERIFY_TASKS` in every workspace,
 * plus the package scripts its lanes call by name (the macOS lane, for
 * example). A task reaches further scripts through the workspace's own
 * `turbo.json` `dependsOn` (the-storm's `lint` is a transit task over
 * `lint:jvm` and `lint:ts`), through `bun run <script>` in a script body, and
 * through Bun's `pre<script>` hook.
 */

import { z } from "zod";

const PackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
  workspaces: z.array(z.string()).optional(),
});

const TurboJsonSchema = z.object({
  tasks: z
    .record(
      z.string(),
      z.object({ dependsOn: z.array(z.string()).optional() }).loose(),
    )
    .optional(),
});

export type Workspace = {
  readonly dir: string;
  /** Every shell command segment of every script CI runs here. */
  readonly commands: readonly string[];
};

const LANES_DIR = "packages/woodpecker-config-extension/src/pipeline/lanes";

/** `bun --no-install run --cwd <dir> <script>` in a lane's command list. */
export function laneScripts(source: string): { dir: string; script: string }[] {
  return [
    ...source.matchAll(
      /bun (?:--no-install )?run --cwd ([\w./-]+) ([\w:.-]+)/gu,
    ),
  ].map((match) => ({ dir: match[1] ?? "", script: match[2] ?? "" }));
}

const BUN_TS_FILE = /\bbun (?:--no-install )?([\w./-]+\.ts)\b/gu;
const BUN_RUN_SCRIPT =
  /\["run",\s*"([\w:.-]+)"\]|\brunPackageScript\(\s*"([\w:.-]+)"\s*\)/gu;

/** Package scripts a Bun wrapper starts with `["run", "<script>"]`. */
export function bunRunScripts(source: string): string[] {
  return [...source.matchAll(BUN_RUN_SCRIPT)]
    .map((match) => match[1] ?? match[2] ?? "")
    .filter((name) => name.length > 0);
}

/**
 * TypeScript files a workspace runs with `bun <file>.ts`.
 * Paths that leave the workspace are ignored.
 */
export function bunTypeScriptTargets(commands: readonly string[]): string[] {
  const targets = new Set<string>();
  for (const command of commands) {
    for (const match of command.matchAll(BUN_TS_FILE)) {
      const target = match[1] ?? "";
      if (
        target.length === 0 ||
        target.includes("..") ||
        target.startsWith("/") ||
        target.startsWith("\\")
      ) {
        continue;
      }
      targets.add(target);
    }
  }
  return [...targets];
}

/** Split a script body into the commands it runs. */
export function commandSegments(body: string): string[] {
  return body
    .split(/&&|\|\||;|\|/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "");
}

/** The bodies of every script CI reaches from `entries`. */
export function ciScriptBodies(
  scripts: Readonly<Record<string, string>>,
  transit: Readonly<Record<string, readonly string[]>>,
  entries: readonly string[],
): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  const bodies: string[] = [];
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    if (seen.has(name)) continue;
    seen.add(name);
    queue.push(...(transit[name] ?? []));
    const body = scripts[name];
    if (body === undefined) continue;
    queue.push(`pre${name}`);
    bodies.push(body);
    for (const match of body.matchAll(
      /\bbun (?:--no-install )?run (?!--)([\w:.-]+)/gu,
    )) {
      queue.push(match[1] ?? "");
    }
  }
  return bodies;
}

async function readJsonc(path: string): Promise<unknown> {
  const file = Bun.file(path);
  return (await file.exists()) ? Bun.JSONC.parse(await file.text()) : {};
}

/** Local `dependsOn` edges of the workspace's own `turbo.json`. */
function transitEdges(turbo: unknown): Record<string, string[]> {
  const tasks = TurboJsonSchema.parse(turbo).tasks ?? {};
  return Object.fromEntries(
    Object.entries(tasks).map(([name, task]) => [
      name,
      (task.dependsOn ?? []).filter((dependency) => !/[#^$]/u.test(dependency)),
    ]),
  );
}

export async function loadWorkspaces(
  root: string,
  verifyTasks: readonly string[],
): Promise<Workspace[]> {
  const rootPackage = PackageJsonSchema.parse(
    await Bun.file(`${root}/package.json`).json(),
  );
  const dirs = rootPackage.workspaces ?? [];
  const globbed = dirs.filter((dir) => /[*?]/u.test(dir));
  if (globbed.length > 0) {
    throw new Error(
      `language coverage reads explicit workspace paths; expand ${globbed.join(", ")}`,
    );
  }
  const lanes: { dir: string; script: string }[] = [];
  for await (const file of new Bun.Glob("*.ts").scan(`${root}/${LANES_DIR}`)) {
    lanes.push(
      ...laneScripts(await Bun.file(`${root}/${LANES_DIR}/${file}`).text()),
    );
  }
  return Promise.all(
    dirs.map(async (dir) => {
      const pkg = PackageJsonSchema.parse(
        await Bun.file(`${root}/${dir}/package.json`).json(),
      );
      const entries = [
        ...verifyTasks,
        ...lanes.filter((lane) => lane.dir === dir).map((lane) => lane.script),
      ];
      const scripts = pkg.scripts ?? {};
      const bodies = ciScriptBodies(
        scripts,
        transitEdges(await readJsonc(`${root}/${dir}/turbo.json`)),
        entries,
      );
      const commands = bodies.flatMap((body) => commandSegments(body));
      const wrapped: string[] = [];
      for (const target of bunTypeScriptTargets(commands)) {
        const file = Bun.file(`${root}/${dir}/${target}`);
        if (!(await file.exists())) continue;
        for (const name of bunRunScripts(await file.text())) {
          const body = scripts[name];
          if (body !== undefined) wrapped.push(body);
        }
      }
      return {
        dir,
        commands: [
          ...commands,
          ...wrapped.flatMap((body) => commandSegments(body)),
        ],
      };
    }),
  );
}

/** The deepest workspace that contains `path`. */
export function ownerWorkspace<T extends { readonly dir: string }>(
  workspaces: readonly T[],
  path: string,
): T | undefined {
  let owner: T | undefined;
  for (const workspace of workspaces) {
    if (
      path.startsWith(`${workspace.dir}/`) &&
      (owner === undefined || workspace.dir.length > owner.dir.length)
    ) {
      owner = workspace;
    }
  }
  return owner;
}
