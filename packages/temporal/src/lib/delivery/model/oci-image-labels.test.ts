import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import type { ArtifactVersion } from "@shepherdjerred/delivery/contract";
import { artifact } from "./testing.ts";
import { readOciImageLabels } from "./oci-image-labels.ts";

const labels = { "red.sjer.delivery.media-schema-generations": "2" };
const config = JSON.stringify({ config: { Labels: labels } });

function digestOf(body: string): string {
  return `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

const manifest = JSON.stringify({ config: { digest: digestOf(config) } });
const image: ArtifactVersion = {
  ...artifact({
    id: "image/media",
    component: "image:media",
    kind: "image",
    uri: "docker.io/shepherdjerred/media",
    version: "2.0.0-1040000",
    character: "a",
  }),
  digest: digestOf(manifest),
  origin: { kind: "first-party" },
  requires: {},
  runtimeDigests: [],
};

test("reads capabilities from the frozen image manifest and configuration", async () => {
  await expect(
    readOciImageLabels(image, (url) =>
      Promise.resolve(
        new Response(String(url).includes("/blobs/") ? config : manifest),
      ),
    ),
  ).resolves.toEqual(labels);
});

test("rejects a capability served under a different configuration digest", async () => {
  const changedConfig = JSON.stringify({ config: { Labels: {} } });
  await expect(
    readOciImageLabels(image, (url) =>
      Promise.resolve(
        new Response(
          String(url).includes("/blobs/") ? changedConfig : manifest,
        ),
      ),
    ),
  ).rejects.toThrow("OCI config bytes differ from the frozen manifest");
});

test("rejects a manifest served under a different image digest", async () => {
  await expect(
    readOciImageLabels({ ...image, digest: digestOf("older image") }, () =>
      Promise.resolve(new Response(manifest)),
    ),
  ).rejects.toThrow(
    "OCI manifest bytes differ from the frozen image selection",
  );
});
