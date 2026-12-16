import { z } from "zod";
import { isNoopScript } from "../../misc/migration-core.ts";

const RootTurboConfigSchema = z
  .object({
    tasks: z
      .object({
        "//#knip": z
          .object({
            dependsOn: z.array(z.string()).optional(),
          })
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

type PackageEntry = {
  readonly name?: string | undefined;
  readonly scripts?: Readonly<Record<string, string>> | undefined;
};

async function collectGenerateWorkspaces(
  root: string,
  packages: ReadonlyMap<string, PackageEntry>,
): Promise<{
  readonly workspacesWithGenerate: Set<string>;
  readonly requiredForKnip: Set<string>;
}> {
  const workspacesWithGenerate = new Set<string>();
  const requiredForKnip = new Set<string>();
  for (const [directory, packageJson] of packages) {
    const name = packageJson.name;
    const generate = packageJson.scripts?.["generate"];
    if (name === undefined || generate === undefined || isNoopScript(generate))
      continue;
    workspacesWithGenerate.add(name);
    const hasPrisma = await Bun.file(
      `${root}/${directory}/prisma/schema.prisma`,
    ).exists();
    if (hasPrisma || name === "@homelab/cdktn") requiredForKnip.add(name);
  }
  return { workspacesWithGenerate, requiredForKnip };
}

/**
 * Workspaces whose `generate` script produces gitignored codegen required by
 * Knip (Prisma clients and CDKTN provider bindings) must stay synced with
 * `turbo.json`'s `//#knip.dependsOn`, and every `#generate` entry listed there
 * must refer to an existing workspace that declares a `generate` script.
 */
export async function collectKnipGenerateSyncErrors(
  root: string,
  packages: ReadonlyMap<string, PackageEntry>,
): Promise<string[]> {
  const turboFile = Bun.file(`${root}/turbo.json`);
  if (!(await turboFile.exists())) return [];
  const turboConfig = RootTurboConfigSchema.parse(
    Bun.JSONC.parse(await turboFile.text()),
  );
  const knipDependsOn = turboConfig.tasks?.["//#knip"]?.dependsOn;
  if (knipDependsOn === undefined) return [];

  const generateDeps = new Set(
    knipDependsOn
      .filter((entry) => entry.endsWith("#generate"))
      .map((entry) => entry.slice(0, -"#generate".length)),
  );
  const { workspacesWithGenerate, requiredForKnip } =
    await collectGenerateWorkspaces(root, packages);

  const missing = [...requiredForKnip]
    .toSorted()
    .filter((name) => !generateDeps.has(name))
    .map(
      (name) =>
        `turbo.json //#knip dependsOn is missing ${name}#generate (workspace generates gitignored Prisma/CDKTN code)`,
    );
  const stale = [...generateDeps]
    .toSorted()
    .filter((name) => !workspacesWithGenerate.has(name))
    .map(
      (name) =>
        `turbo.json //#knip dependsOn lists stale ${name}#generate (no workspace with a generate script has that name)`,
    );
  return [...missing, ...stale];
}
