import path from "node:path";
import { expect, test } from "vitest";
import { recipeCapabilities } from "./recipe-capabilities.ts";

const formats =
  'export const ArtifactParameterFormatSchema = z.enum(["reference", "tag-digest"]);';
const inline = 'z.strictObject({ kind: z.literal("sync"), ...stepFields })';
const union = (members: string) =>
  `export const KubernetesStepSchema = z.discriminatedUnion("kind", [${members}]);`;
const target =
  'export const StreamIdleStepSchema = z.strictObject({kind: z.literal("stream-idle"), ...stepFields, holdLimitMinutes: z.number()});';
const imported = 'import { StreamIdleStepSchema } from "./recipe-target.ts";';

test("reads the original inline union without executing the reader or accepting stray literals", () => {
  const contract = `
    throw new Error("never executed");
    // z.literal("stream-idle")
    const unrelated = z.enum(["digest"]);
    export const Other = z.strictObject({kind: z.literal("debug")});
    ${formats}
    ${union(inline)}
  `;
  expect(recipeCapabilities({ contract, target })).toEqual({
    artifactFormats: new Set(["reference", "tag-digest"]),
    stepKinds: new Set(["sync"]),
  });
});

test("resolves the referenced target inside the original contract", () => {
  const contract =
    imported + formats + union(`${inline}, StreamIdleStepSchema`);
  expect(recipeCapabilities({ contract, target }).stepKinds).toEqual(
    new Set(["sync", "stream-idle"]),
  );
});

const read = (file: string) =>
  Bun.file(
    path.resolve(
      import.meta.dir,
      "../../../packages/delivery/src/shared/model",
      file,
    ),
  ).text();

test("reads the current split Delivery schemas", async () => {
  const actual = recipeCapabilities({
    contract: await read("recipe-contract.ts"),
    steps: await read("recipe-steps.ts"),
    target: await read("recipe-target.ts"),
  });
  expect(actual.artifactFormats).toContain("reference");
  expect(actual.artifactFormats).toContain("digest");
  expect(actual.stepKinds).toContain("apply-safety");
  expect(actual.stepKinds).toContain("stream-idle");
  expect(actual.stepKinds).not.toContain("kubernetes-application");
});

test.each([
  ["an undeclared schema", formats, "missing KubernetesStepSchema"],
  [
    "a missing module",
    formats + 'import { KubernetesStepSchema } from "./recipe-steps.ts";',
    "missing recipe-steps.ts",
  ],
  [
    "a dynamic enum",
    formats.replace('["reference", "tag-digest"]', "choices") + union(inline),
    "literal array",
  ],
  [
    "a dynamic format",
    formats.replace('"reference"', "label") + union(inline),
    "string literal",
  ],
  [
    "another discriminator",
    formats + union(inline).replace('"kind"', '"type"'),
    "kind discriminator",
  ],
  ["a different schema", formats + union("z.object({})"), "z.strictObject"],
  [
    "a dynamic shape",
    formats + union("z.strictObject(fields)"),
    "literal Kubernetes step shape",
  ],
  [
    "an unknown spread",
    formats + union(inline.replace("stepFields", "extra")),
    "unrecognized Kubernetes step property",
  ],
  [
    "multiple kinds",
    formats +
      union(inline.replace("...stepFields", 'kind: z.literal("other")')),
    "duplicate Kubernetes step kind",
  ],
  [
    "a missing kind",
    formats + union("z.strictObject({ ...stepFields })"),
    "missing Kubernetes step kind",
  ],
  [
    "an unbound step name",
    formats + union("StreamIdleStepSchema"),
    "z.strictObject",
  ],
  [
    "a type-only step reference",
    imported.replace("import {", "import type {") +
      formats +
      union("StreamIdleStepSchema"),
    "z.strictObject",
  ],
  [
    "an unknown step module",
    imported.replace("recipe-target", "other") +
      formats +
      union("StreamIdleStepSchema"),
    "z.strictObject",
  ],
])("refuses %s", (_case, contract, error) => {
  expect(() => recipeCapabilities({ contract, target })).toThrow(error);
});
