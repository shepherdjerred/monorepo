import { z } from "zod";
import {
  changedFiles,
  resolveChangeBase,
  textAt,
  type Environment,
} from "../../tools/change-scope.ts";
import type { recipeCapabilities } from "./recipe-capabilities.ts";

const recipes = "packages/delivery/registrations/v2";
const model = "packages/delivery/src/shared/model";
const contractFile = model + "/recipe-contract.ts";
const stepsFile = model + "/recipe-steps.ts";
const targetFile = model + "/recipe-target.ts";
const readerFiles = [contractFile, stepsFile, targetFile];

type Capabilities = ReturnType<typeof recipeCapabilities>;

const tagged = z.object({ kind: z.string().min(1) });
const revision = z.object({ definition: z.unknown() });
const compound = z.object({ subRecipes: z.array(revision) });
const operator = z.object({ wrapped: z.unknown() });
const application = z.object({
  steps: z.array(tagged),
  artifactParameters: z
    .record(z.string(), z.object({ format: z.string().min(1) }))
    .optional(),
});

// Check only the fields that the Kubernetes application reader dispatches
// on. Tofu has a different set of steps. Full schema validation stays in Delivery.
function unsupported(definition: unknown, supported: Capabilities): string[] {
  const { kind } = tagged.parse(definition);
  if (kind === "compound")
    return compound
      .parse(definition)
      .subRecipes.flatMap((child) => unsupported(child.definition, supported));
  if (kind === "operator-run")
    return unsupported(operator.parse(definition).wrapped, supported);
  if (kind !== "kubernetes-application") return [];

  const { steps, artifactParameters } = application.parse(definition);
  const missing = new Set<string>();
  for (const step of steps) {
    if (!supported.stepKinds.has(step.kind))
      missing.add("step kind " + JSON.stringify(step.kind));
  }
  for (const { format } of Object.values(artifactParameters ?? {})) {
    if (!supported.artifactFormats.has(format))
      missing.add("artifact format " + JSON.stringify(format));
  }
  return [...missing];
}

async function readCapabilities(
  read: (file: string) => Promise<string | undefined>,
) {
  const { recipeCapabilities } = await import("./recipe-capabilities.ts");
  const [contract, steps, target] = await Promise.all(
    readerFiles.map(async (file) => await read(file)),
  );
  if (contract === undefined)
    throw new Error("Missing Delivery reader " + contractFile);
  return recipeCapabilities({
    contract,
    ...(steps === undefined ? {} : { steps }),
    ...(target === undefined ? {} : { target }),
  });
}

async function current(root: string, file: string) {
  const source = Bun.file(root + "/" + file);
  return (await source.exists()) ? source.text() : undefined;
}

/** A train can include separate schema and usage PRs. Both have to be
 * readable by the same base. Git objects are inspected as data, never run. */
export async function collectRecipeCompatibilityErrors(
  root: string,
  env: Environment = Bun.env,
): Promise<string[]> {
  const base = await resolveChangeBase("compliance-check", root, env);
  const changed = await changedFiles(root, base, [recipes, ...readerFiles]);
  // A parser refactor must not strand the next change on an unreadable base.
  if (readerFiles.some((file) => changed.has(file))) {
    await readCapabilities(async (file) => await current(root, file));
  }
  let supported: Capabilities | undefined;
  const errors: string[] = [];
  for (const file of changed) {
    if (!file.startsWith(recipes + "/") || !file.endsWith("/recipe.json"))
      continue;
    const source = await current(root, file);
    if (source === undefined) continue;
    supported ??= await readCapabilities(
      async (path) => await textAt(root, base, path),
    );
    try {
      const input: unknown = JSON.parse(source);
      const missing = new Set(
        unsupported(revision.parse(input).definition, supported),
      );
      if (missing.size > 0) {
        errors.push(
          file +
            " uses " +
            [...missing].join(", ") +
            " unsupported by Delivery at " +
            base.slice(0, 10) +
            ". Land reader support first, verify the control plane has deployed it, then submit the recipe separately.",
        );
      }
    } catch (error: unknown) {
      throw new Error("Cannot check Delivery recipe " + file, { cause: error });
    }
  }
  return errors;
}
