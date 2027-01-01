import { expect, test } from "vitest";
import { CATALOG_CORE } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import {
  SCOUT_SUPPORT_INBOX_ARCHIVES,
  SCOUT_SUPPORT_INBOX_EPOCH,
} from "@shepherdjerred/ops-model/static-release-targets.ts";
import { run } from "../run.ts";
import {
  requireScoutArchiveBackendEpoch,
  scoutArchivePublicationBucket,
} from "./scout-inbox-archive.ts";

const bucket = "scout-frontend-beta";
const compatibleBucket = "scout-frontend-beta-support-inbox-v1";
const digest = `sha256:${"a".repeat(64)}`;
const compatibleSource = "b".repeat(40);
const oldSource = "c".repeat(40);

test("uses the existing archive until Scout declares its inbox component", () => {
  const componentName = SCOUT_SUPPORT_INBOX_ARCHIVES[bucket];
  if (componentName === undefined)
    throw new Error("Expected the Scout beta inbox archive");
  const inactive = {
    ...CATALOG_CORE,
    services: CATALOG_CORE.services.map((service) =>
      service.id === "scout-for-lol"
        ? {
            ...service,
            components: service.components.filter(
              ({ name }) => name !== componentName,
            ),
          }
        : service,
    ),
  };
  expect(scoutArchivePublicationBucket(bucket, inactive)).toBe(bucket);
  const active = {
    ...inactive,
    services: inactive.services.map((service) =>
      service.id === "scout-for-lol"
        ? {
            ...service,
            components: [
              ...service.components,
              {
                name: componentName,
                producer: "first-party" as const,
              },
            ],
          }
        : service,
    ),
  };
  expect(scoutArchivePublicationBucket(bucket, active)).toBe(compatibleBucket);
});

test("certifies a freshly built backend from its own exact source revision", async () => {
  const image = {
    provenance: "current-build",
    digest,
    sourceRevision: compatibleSource,
    repositoryId: 1,
    pipelineNumber: 42,
  } as const;
  await expect(
    requireScoutArchiveBackendEpoch(image, async (source) => {
      expect(source).toBe(compatibleSource);
      return JSON.stringify({ epoch: SCOUT_SUPPORT_INBOX_EPOCH });
    }),
  ).resolves.toBeUndefined();
});

test("reads the committed qualification marker from the producing revision", async () => {
  const { stdout } = await run(["git", "rev-parse", "HEAD"], {
    capture: true,
    echoCapturedStdout: false,
  });
  await expect(
    requireScoutArchiveBackendEpoch({
      provenance: "current-build",
      sourceRevision: stdout.trim(),
    }),
  ).resolves.toBeUndefined();
});

test("refuses an older retained backend even when the new archive comes from a compatible checkout", async () => {
  const image = {
    provenance: "qualified-artifact",
    artifact: {
      id: "ci/1/4/image/scout-for-lol",
      serviceId: "scout-for-lol",
      component: "image:scout-for-lol",
      kind: "image",
      uri: "docker.io/shepherdjerred/scout-for-lol",
      version: "2.0.0-4",
      digest,
      sourceRevision: oldSource,
      buildId: "ci/1/4",
      createdAt: "2027-01-01T00:01:00Z",
    },
  } as const;
  await expect(
    requireScoutArchiveBackendEpoch(image, async (source) => {
      expect(source).toBe(oldSource);
      return "{}";
    }),
  ).rejects.toThrow(/epoch/u);
});
