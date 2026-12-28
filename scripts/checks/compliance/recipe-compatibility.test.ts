import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { collectRecipeCompatibilityErrors } from "./recipe-compatibility.ts";

const model = "packages/delivery/src/shared/model/recipe-contract.ts";
const recipe = "packages/delivery/registrations/v2/example/prod/recipe.json";
const next = "packages/delivery/registrations/v2/second/prod/recipe.json";
const previous = `
export const ArtifactParameterFormatSchema = z.enum(["reference","tag-digest"]);
export const KubernetesStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({kind:z.literal("sync")})
]);
`;
const expanded = previous
  .replace('"reference"', '"digest","reference"')
  .replace(
    "z.strictObject(",
    'z.strictObject({kind:z.literal("stream-idle")}),z.strictObject(',
  );
const app = { kind: "kubernetes-application", steps: [{ kind: "sync" }] };
const withIdle = { ...app, steps: [...app.steps, { kind: "stream-idle" }] };
const withDigest = {
  ...app,
  artifactParameters: { foo: { format: "digest" }, bar: { format: "digest" } },
};
const wrapper = (wrapped: object) => ({ kind: "operator-run", wrapped });

let root: string;
function git(...args: string[]) {
  const command = Bun.spawnSync(["git", ...args], {
    cwd: root,
    windowsHide: true,
  });
  expect(command.exitCode, command.stderr.toString()).toBe(0);
  return command.stdout.toString().trim();
}
async function write(file: string, definition: unknown) {
  await Bun.write(
    path.join(root, file),
    JSON.stringify({ id: "test/prod/2", definition }),
    { createPath: true },
  );
}
function check(base = "HEAD") {
  return collectRecipeCompatibilityErrors(root, { CI_CHANGED_BASE: base });
}
function commit(...files: string[]) {
  git("add", "--", ...files);
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "recipe-compat-"));
  git("init", "-q");
  await Bun.write(path.join(root, model), previous, { createPath: true });
  await write(recipe, app);
  commit(model, recipe);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("uses the pinned base even when a later commit taught HEAD the new step", async () => {
  const base = git("rev-parse", "HEAD");
  await Bun.write(path.join(root, model), expanded);
  expect(await check()).toEqual([]);
  commit(model);
  await write(recipe, withIdle);
  git("add", "--", recipe);
  const findings = await check(base);
  expect(findings).toEqual([
    expect.stringContaining(recipe + ' uses step kind "stream-idle"'),
  ]);
  expect(findings[0]).toContain(base.slice(0, 10));
  expect(await check()).toEqual([]);
});

test("finds each affected recipe once, including new, compound and wrapped recipes", async () => {
  await Bun.write(path.join(root, model), expanded);
  await write(recipe, withDigest);
  await write(next, {
    kind: "compound",
    subRecipes: [
      { definition: wrapper(withIdle) },
      { definition: withDigest },
      { definition: { kind: "tofu", steps: [{ kind: "plan" }] } },
      { definition: wrapper(withIdle) },
    ],
  });
  const findings = await check();
  expect(findings).toHaveLength(2);
  expect(findings).toContainEqual(
    expect.stringContaining(
      recipe + ' uses artifact format "digest" unsupported',
    ),
  );
  expect(findings).toContainEqual(
    expect.stringContaining(
      next +
        ' uses step kind "stream-idle", artifact format "digest" unsupported',
    ),
  );
  expect(findings[0]).toContain("Land reader support first");
});

test("keeps other domains, deletions and ancillary files out of scope", async () => {
  expect(await check()).toEqual([]);
  await unlink(path.join(root, recipe));
  await write(next, wrapper({ kind: "tofu", steps: [{ kind: "apply" }] }));
  await write(recipe.replace("recipe.json", "configuration.json"), withDigest);
  await write("somewhere/recipe.json", withIdle);
  expect(await check()).toEqual([]);
});

test("does not accept a malformed registration or an unreadable reader", async () => {
  await write(recipe, { kind: "kubernetes-application", steps: [{}] });
  await expect(check()).rejects.toThrow(
    "Cannot check Delivery recipe " + recipe,
  );
  await unlink(path.join(root, model));
  await expect(check()).rejects.toThrow("Missing Delivery reader");
  await Bun.write(path.join(root, model), "export const renamed = 1;");
  await expect(check()).rejects.toThrow(/recipe capabilities/u);
  await expect(check("does-not-exist")).rejects.toThrow(
    /cannot resolve the change base/u,
  );
});
