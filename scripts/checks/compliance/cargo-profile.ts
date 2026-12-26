import { z } from "zod";
import { CARGO_CI_DEBUGINFO_ENVIRONMENT } from "../../../packages/woodpecker-config-extension/src/pipeline/sccache-webdav.ts";

/** The verify tasks that can run cargo. */
const CARGO_TASKS = [
  "build",
  "build:local",
  "typecheck",
  "lint",
  "test",
  "test:local",
  "test:ci",
] as const;

/** CI's debuginfo settings that Cargo reads from the environment. */
const PROFILE_VARIABLES = Object.keys(CARGO_CI_DEBUGINFO_ENVIRONMENT).filter(
  (name) => name.startsWith("CARGO_PROFILE_"),
);

const TurboSchema = z.object({
  tasks: z
    .record(
      z.string(),
      z.object({ passThroughEnv: z.array(z.string()).optional() }),
    )
    .optional(),
});
const CiTestsSchema = z.object({
  steps: z.array(
    z.object({
      runner: z.string(),
      command: z.array(z.string()).optional(),
    }),
  ),
});

async function ciTestsRunCargo(directory: string): Promise<boolean> {
  const file = Bun.file(`${directory}/ci-tests.json`);
  if (!(await file.exists())) return false;
  return CiTestsSchema.parse(await file.json()).steps.some(
    (step) =>
      step.runner === "cargo" || (step.command?.includes("cargo") ?? false),
  );
}

/**
 * Turbo's strict env mode strips CI's Cargo debuginfo variables, so every task
 * that runs cargo in a workspace with its own `Cargo.toml` must list them in
 * `passThroughEnv`. The rule lives in this check because every affected run
 * includes it: a test in another workspace does not run when only the Cargo
 * package changes.
 */
export async function collectCargoProfileErrors(
  root: string,
  packages: ReadonlyMap<
    string,
    { readonly scripts?: Readonly<Record<string, string>> | undefined }
  >,
): Promise<string[]> {
  const errors: string[] = [];
  for (const [directory, { scripts }] of packages) {
    const base = `${root}/${directory}`;
    if (!(await Bun.file(`${base}/Cargo.toml`).exists())) continue;
    const cargoCi = await ciTestsRunCargo(base);
    const tasks = CARGO_TASKS.filter(
      (task) =>
        scripts?.[task]?.includes("cargo") === true ||
        (task === "test:ci" && cargoCi),
    );
    if (tasks.length === 0) continue;
    const turbo = Bun.file(`${base}/turbo.json`);
    const config = (await turbo.exists())
      ? TurboSchema.parse(Bun.JSONC.parse(await turbo.text()))
      : {};
    for (const task of tasks) {
      const passed = config.tasks?.[task]?.passThroughEnv ?? [];
      const missing = PROFILE_VARIABLES.filter(
        (name) => !passed.includes(name),
      );
      if (missing.length > 0) {
        errors.push(
          `${directory}/turbo.json ${task} runs cargo without ${missing.join(", ")} in passThroughEnv`,
        );
      }
    }
  }
  return errors;
}
