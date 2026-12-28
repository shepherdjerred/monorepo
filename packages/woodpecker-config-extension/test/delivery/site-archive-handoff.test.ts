import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { deliveryPublicationSteps } from "#src/pipeline/lanes/delivery.ts";
import {
  JOIN_SITE_ARCHIVES,
  STAGE_SITE_ARCHIVES,
} from "#src/pipeline/lanes/site-archive-handoff.ts";
import { TEST_IMAGES } from "#test-identity";

// Run both generated commands against local receipts. The checkout owns
// archive validation and catalog lookup. Record both inputs to its parser.
async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), "site-receipts-"));
  const file = (name: string) => Bun.file(path.join(root, name));
  await mkdir(path.join(root, "metadata"));
  await Bun.write(
    file("scripts/ci/write-site-archive-handoff.ts"),
    `
    export const SITE_ARCHIVE_METADATA_DIRECTORY = "metadata";
    export function siteArchivePublications(scout, archives) {
      if (archives.includes("unowned")) throw new Error("missing owner");
      return { scout, archives };
    }`,
  );
  await Bun.write(
    file("scripts/lib/ci/ci-handoff.ts"),
    `
    export const readRequiredHandoff = key => Bun.file(key).text();
    export const writeJsonHandoff = (key, value) => Bun.write(key, JSON.stringify(value));`,
  );
  return {
    file,
    async run(command: string) {
      const proc = Bun.spawn(["bash", "-euc", command], {
        cwd: root,
        windowsHide: true,
        env: { PATH: Bun.env["PATH"] },
        stderr: "pipe",
      });
      const message = await new Response(proc.stderr).text();
      return { code: await proc.exited, message };
    },
    async [Symbol.asyncDispose]() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("independent sites validate before Scout and join in filename order at registration", async () => {
  await using ci = await workspace();
  await Bun.write(ci.file("metadata/z.json"), '"second"');
  await Bun.write(ci.file("metadata/a.json"), '"first"');
  await Bun.write(ci.file("metadata/ignore.txt"), "not metadata");
  const staged = await ci.run(STAGE_SITE_ARCHIVES);
  expect(staged.code, staged.message).toBe(0);
  expect(await ci.file("site-artifacts").exists()).toBe(false);
  await ci.file("metadata/a.json").delete();
  await Bun.write(ci.file("scout-site-artifacts"), '["backend-bound"]');
  const joined = await ci.run(JOIN_SITE_ARCHIVES);
  expect(joined.code, joined.message).toBe(0);
  expect(await ci.file("site-artifacts").json()).toEqual({
    scout: ["backend-bound"],
    archives: ["first", "second"],
  });
});

test("the producer cannot stage a rejected archive", async () => {
  await using ci = await workspace();
  await Bun.write(ci.file("metadata/site.json"), '"unowned"');
  const result = await ci.run(STAGE_SITE_ARCHIVES);
  expect(result.code).not.toBe(0);
  expect(result.message).toContain("missing owner");
  expect(await ci.file("independent-site-archives").exists()).toBe(false);
});

test("both receipts are required, including empty selections", async () => {
  await using ci = await workspace();
  const scout = ci.file("scout-site-artifacts");
  const sites = ci.file("independent-site-archives");
  await Bun.write(scout, "[]");
  const withoutSites = await ci.run(JOIN_SITE_ARCHIVES);
  expect(withoutSites.code).not.toBe(0);
  await scout.delete();
  const staged = await ci.run(STAGE_SITE_ARCHIVES);
  expect(staged.code, staged.message).toBe(0);
  const withoutScout = await ci.run(JOIN_SITE_ARCHIVES);
  expect(withoutScout.code).not.toBe(0);
  expect(await ci.file("site-artifacts").exists()).toBe(false);
  await Bun.write(scout, "[]");
  const result = await ci.run(JOIN_SITE_ARCHIVES);
  expect(result.code, result.message).toBe(0);
  expect(await ci.file("site-artifacts").json()).toEqual({
    scout: [],
    archives: [],
  });
  expect(await sites.json()).toEqual([]);
});

test.each(["{}", '""', '["unowned"]', "["])(
  "registration rejects invalid staged input %s",
  async (input) => {
    await using ci = await workspace();
    await Bun.write(ci.file("scout-site-artifacts"), "[]");
    await Bun.write(ci.file("independent-site-archives"), input);
    const invalid = await ci.run(JOIN_SITE_ARCHIVES);
    expect(invalid.code).not.toBe(0);
    expect(await ci.file("site-artifacts").exists()).toBe(false);
  },
);

const publicationCommands = (enabled: boolean) =>
  deliveryPublicationSteps(TEST_IMAGES, true, enabled).flatMap(
    (step) => step.commands,
  );

test("join receipts before registration, only for static archives", () => {
  const full = publicationCommands(true);
  expect(full).toContain(JOIN_SITE_ARCHIVES);
  expect(full.indexOf(JOIN_SITE_ARCHIVES)).toBeLessThan(
    full.indexOf(
      "bun --no-install scripts/ci/publish-delivery.ts --static-archives",
    ),
  );
  expect(publicationCommands(false)).not.toContain(JOIN_SITE_ARCHIVES);
});
