import { unlink } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createGitFixture, type GitFixture } from "../../lib/test-git.ts";
import { collectVersionCatalogCompatibilityErrors } from "./version-catalog-compatibility.ts";

const catalog = "packages/version-catalog/src/catalog.json";
const schema = "packages/version-catalog/src/schema.json";
const chart = {
  name: "alloy",
  value: "1.2.3",
  category: "upstream",
  artifactType: "helm-chart",
  management: { managed: true, datasource: "helm", versioning: "semver" },
};
const digest = "sha256:" + "a".repeat(64);
function pins(...entries: object[]) {
  return JSON.stringify({
    $schema: "./schema.json",
    schemaVersion: 1,
    entries,
  });
}
function contract(fields: object, strict = true) {
  return JSON.stringify({
    type: "object",
    properties: {
      entries: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: !strict,
          properties: {
            name: { type: "string" },
            value: { type: "string" },
            category: { enum: ["upstream", "internal-image"] },
            artifactType: { enum: ["image", "helm-chart"] },
            management: { oneOf: [{ type: "object" }] },
            ...fields,
          },
        },
      },
    },
  });
}

let repo: GitFixture;
beforeEach(async () => {
  repo = await createGitFixture({
    [catalog]: pins(chart),
    [schema]: contract({}),
  });
});
afterEach(async () => await repo.remove());

function check(base = "HEAD") {
  return collectVersionCatalogCompatibilityErrors(repo.root, {
    CI_CHANGED_BASE: base,
  });
}

test("compares independent schema and data changes on a train to their common base", async () => {
  const base = repo.git("rev-parse", "HEAD");
  repo.git("switch", "-c", "reader");
  await repo.put(schema, contract({ digest: { type: "string" } }));
  expect(await check()).toEqual([]);
  const reader = repo.commit("reader only");
  repo.git("switch", "-c", "data", base);
  await repo.put(
    catalog,
    pins({ ...chart, digest }, { ...chart, name: "argo-cd", digest }),
  );
  repo.commit("catalog values");
  repo.git("merge", "--no-edit", "reader");
  const errors = await check(base);
  expect(errors).toEqual([
    expect.stringContaining('field "digest" on alloy, argo-cd'),
  ]);
  expect(errors[0]).toContain(base.slice(0, 10));
  expect(errors[0]).toContain("verify Delivery has deployed it");
  expect(await check(reader)).toEqual([]);
});

test("checks unstaged keys on new entries against the committed schema", async () => {
  await repo.put(schema, contract({ checksum: { type: "string" } }));
  await repo.put(
    catalog,
    pins(chart, { ...chart, name: "new", checksum: digest }),
  );
  expect(await check()).toEqual([
    expect.stringContaining('field "checksum" on new'),
  ]);
});

test("ignores unrelated edits, normal pin changes and nested metadata", async () => {
  await repo.put("other/catalog.json", "invalid");
  expect(await check()).toEqual([]);
  await repo.put(
    catalog,
    pins({ ...chart, value: "1.2.4", management: { managed: false } }),
  );
  expect(await check()).toEqual([]);
});

test("fails closed on malformed catalog data and missing files", async () => {
  for (const content of ["{", "{}", pins(), pins({ name: "empty" })]) {
    await repo.put(catalog, content);
    await expect(check()).rejects.toThrow(catalog);
  }
  await unlink(path.join(repo.root, catalog));
  await expect(check()).rejects.toThrow(catalog);
});

test("rejects an unreadable reader contract at either revision", async () => {
  await repo.put(schema, contract({}, false));
  await expect(check()).rejects.toThrow(schema);
  repo.commit("unrecognized reader shape");
  await repo.put("README.md", "unrelated change");
  expect(await check()).toEqual([]);
  await repo.put(catalog, pins({ ...chart, value: "2.0.0" }));
  await expect(check()).rejects.toThrow(schema);
  await unlink(path.join(repo.root, schema));
  repo.commit("missing base schema");
  await repo.put(catalog, pins(chart));
  await expect(check()).rejects.toThrow("Missing " + schema);
});
