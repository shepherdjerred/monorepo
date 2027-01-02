import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  publishStaticSiteArchive,
  staticArchiveUris,
  staticSiteComponent,
} from "./static-site-publication.ts";

const uploads = vi.hoisted(() => {
  const published: { uri: string; digest: string }[] = [];
  return published;
});
vi.mock("./artifacts/immutable-archive.ts", () => ({
  publishImmutableArchive: (input: { uri: string; digest: string }) => {
    uploads.push({ uri: input.uri, digest: input.digest });
    return Promise.resolve();
  },
}));

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "static-site-publication-"));
  uploads.length = 0;
  vi.stubEnv("CI_REPO_ID", "1");
  vi.stubEnv("CI_PIPELINE_NUMBER", "42");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(scratch, { recursive: true });
});

async function publish() {
  const source = path.join(scratch, "dist");
  await Bun.write(path.join(source, "index.html"), "<p>site</p>\n");
  const metadataDirectory = path.join(scratch, "metadata");
  await publishStaticSiteArchive({
    bucket: "sjer-red",
    source,
    metadataDirectory,
  });
  const metadata: unknown = await Bun.file(
    path.join(metadataDirectory, "sjer-red.json"),
  ).json();
  return metadata;
}

describe("static site archive publication", () => {
  test("registers the `archive:` component the site recipes request", async () => {
    const metadata = await publish();
    const [upload] = uploads;
    expect(upload).toBeDefined();
    expect(metadata).toMatchObject({
      id: "ci/1/42/site/sjer-red",
      component: "archive:sjer-red",
      kind: "archive",
      uri: staticArchiveUris("sjer-red", upload?.digest ?? "").compressed,
      digest: upload?.digest,
      version: "build-42",
    });
  });

  test("names components only for valid buckets", () => {
    expect(staticSiteComponent("scout-frontend")).toBe(
      "archive:scout-frontend",
    );
    expect(() => staticSiteComponent("Not A Bucket")).toThrow(
      "Invalid static archive identity",
    );
  });
});
