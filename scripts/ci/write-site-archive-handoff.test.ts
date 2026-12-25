import { describe, expect, test } from "vitest";
import { CATALOG_CORE } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { publicationOwners } from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import { buildPublications } from "./publish-delivery.ts";
import { siteArchivePublications } from "./write-site-archive-handoff.ts";

const digest = `sha256:${"a".repeat(64)}`;
function siteArchive(bucket: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `ci/1/42/site/${bucket}`,
    component: `archive:${bucket}`,
    kind: "archive",
    uri: `s3://delivery-artifacts/sites/${bucket}/${"a".repeat(64)}.tar`,
    digest,
    version: "build-42",
    ...overrides,
  };
}
const scout = [
  {
    serviceId: "scout-for-lol",
    artifact: siteArchive("scout-frontend", {
      requires: { "image:scout-for-lol": digest },
    }),
  },
];
/** Legacy component name a producer must not emit. */
function legacySiteArchive(bucket: string) {
  return siteArchive(bucket, { component: `site:${bucket}` });
}
const catalog = publicationOwners();
/** The catalog document as it would read without the sjer.red site service. */
const withoutSjerRed = publicationOwners({
  core: {
    ...CATALOG_CORE,
    services: CATALOG_CORE.services.filter(
      (service) => service.id !== "sjer-red",
    ),
  },
});

const publish = (artifact: unknown) =>
  siteArchivePublications([], [artifact], catalog);

describe("static site handoff ownership", () => {
  test("stamps each independent archive with its own bucket-named service and keeps Scout's owner", () => {
    const publications = siteArchivePublications(
      scout,
      [siteArchive("sjer-red"), siteArchive("resume")],
      catalog,
    );
    expect(
      publications.map((entry) => [entry.serviceId, entry.artifact.component]),
    ).toEqual([
      ["scout-for-lol", "archive:scout-frontend"],
      ["sjer-red", "archive:sjer-red"],
      ["resume", "archive:resume"],
    ]);
    expect(publications[0]?.artifact.requires).toEqual({
      "image:scout-for-lol": digest,
    });
  });

  test("accepts a compressed archive only at its own bucket and digest", () => {
    const uri = `s3://delivery-artifacts/sites/resume/${"a".repeat(64)}.tar.zst`;
    expect(publish(siteArchive("resume", { uri }))).toMatchObject([
      { serviceId: "resume", artifact: { uri, digest } },
    ]);
    for (const refused of [
      siteArchive("resume", { uri: uri.replace("/resume/", "/sjer-red/") }),
      siteArchive("resume", { uri, digest: `sha256:${"b".repeat(64)}` }),
      siteArchive("resume", { uri: `${uri}.zst` }),
    ])
      expect(() => publish(refused)).toThrow("requires a site archive");
  });

  test("a bucket without a catalog service, a non-site archive, or a foreign Scout owner fails in the producing step", () => {
    expect(() =>
      siteArchivePublications(scout, [siteArchive("sjer-red")], withoutSjerRed),
    ).toThrow("requires a service catalog owner sjer-red");
    expect(() =>
      siteArchivePublications(
        [],
        [siteArchive("other", { component: "archive:other-bundle" })],
        catalog,
      ),
    ).toThrow("requires a site archive");
    // A producer naming legacy `site:` components cannot compose a catalog set.
    expect(() =>
      siteArchivePublications(scout, [legacySiteArchive("sjer-red")], catalog),
    ).toThrow("requires a site archive, not site:sjer-red");
    expect(() =>
      siteArchivePublications(
        [{ ...scout[0], artifact: legacySiteArchive("scout-frontend") }],
        [],
        catalog,
      ),
    ).toThrow("Scout's site handoff requires a site archive");
    expect(() =>
      siteArchivePublications(
        [{ ...scout[0], serviceId: "scout-frontend" }],
        [],
        catalog,
      ),
    ).toThrow();
  });

  test("registration accepts the stamped owners and groups one build per site service", async () => {
    const siteArtifacts = siteArchivePublications(
      scout,
      [siteArchive("sjer-red"), siteArchive("resume")],
      catalog,
    );
    const builds = await buildPublications(
      {
        digests: {},
        charts: undefined,
        siteArtifacts,
        sourceRevision: "c".repeat(40),
        ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/42",
        pipelineNumber: 42,
        repositoryId: 1,
        capturedAt: "2026-10-17T10:00:00.000Z",
        owners: catalog,
      },
      {
        inspectImage: () => {
          throw new Error("No image was produced");
        },
        chartArtifact: () => {
          throw new Error("No chart was produced");
        },
      },
    );
    expect(
      builds.map((build) => [
        build.serviceId,
        build.artifacts.map((artifact) => artifact.component),
      ]),
    ).toEqual([
      ["scout-for-lol", ["archive:scout-frontend"]],
      ["sjer-red", ["archive:sjer-red"]],
      ["resume", ["archive:resume"]],
    ]);
    await expect(
      buildPublications(
        {
          digests: {},
          charts: undefined,
          siteArtifacts,
          sourceRevision: "c".repeat(40),
          ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/42",
          pipelineNumber: 42,
          repositoryId: 1,
          capturedAt: "2026-10-17T10:00:00.000Z",
          owners: withoutSjerRed,
        },
        {
          inspectImage: () => {
            throw new Error("No image was produced");
          },
          chartArtifact: () => {
            throw new Error("No chart was produced");
          },
        },
      ),
    ).rejects.toThrow("unknown service sjer-red");
  });
});
