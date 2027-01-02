import { describe, expect, test } from "vitest";
import {
  listRunningClusterImagesFromApi,
  normalizeClusterImageRef,
} from "./cluster-images.ts";

const DIGEST_A = `sha256:${"a".repeat(64)}`;
const DIGEST_B = `sha256:${"b".repeat(64)}`;
const DIGEST_C = `sha256:${"c".repeat(64)}`;

describe("normalizeClusterImageRef", () => {
  test("normalizes first-party docker-pullable and short docker hub refs", () => {
    expect(
      normalizeClusterImageRef(
        `docker-pullable://docker.io/shepherdjerred/temporal-worker@${DIGEST_A}`,
      ),
    ).toEqual({
      imageRef: `docker.io/shepherdjerred/temporal-worker@${DIGEST_A}`,
      repository: "docker.io/shepherdjerred/temporal-worker",
      digest: DIGEST_A,
      isFirstParty: true,
    });

    expect(
      normalizeClusterImageRef(`shepherdjerred/alert-dashboard@${DIGEST_B}`),
    ).toEqual({
      imageRef: `docker.io/shepherdjerred/alert-dashboard@${DIGEST_B}`,
      repository: "docker.io/shepherdjerred/alert-dashboard",
      digest: DIGEST_B,
      isFirstParty: true,
    });
  });

  test("normalizes third-party, official library, and bare-digest refs", () => {
    expect(
      normalizeClusterImageRef(`ghcr.io/siderolabs/talos@${DIGEST_A}`),
    ).toEqual({
      imageRef: `ghcr.io/siderolabs/talos@${DIGEST_A}`,
      repository: "ghcr.io/siderolabs/talos",
      digest: DIGEST_A,
      isFirstParty: false,
    });

    expect(normalizeClusterImageRef(`nginx@${DIGEST_B}`)).toEqual({
      imageRef: `docker.io/library/nginx@${DIGEST_B}`,
      repository: "docker.io/library/nginx",
      digest: DIGEST_B,
      isFirstParty: false,
    });

    expect(
      normalizeClusterImageRef(`docker://${DIGEST_C}`, "postgres:17.2"),
    ).toEqual({
      imageRef: `docker.io/library/postgres@${DIGEST_C}`,
      repository: "docker.io/library/postgres",
      digest: DIGEST_C,
      isFirstParty: false,
    });
  });

  test("ignores refs without a valid sha256 digest", () => {
    expect(normalizeClusterImageRef("nginx:latest")).toBeUndefined();
    expect(normalizeClusterImageRef("docker://sha256:short")).toBeUndefined();
    expect(normalizeClusterImageRef("")).toBeUndefined();
  });
});

describe("listRunningClusterImagesFromApi", () => {
  test("paginates running pods, includes initContainers, and deduplicates by digest", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      requestedUrls.push(url);
      if (requestedUrls.length === 1) {
        return Response.json({
          metadata: { continue: "page-2" },
          items: [
            {
              metadata: { namespace: "sample" },
              status: {
                containerStatuses: [
                  {
                    name: "worker",
                    image: "shepherdjerred/temporal-worker:sha-123",
                    imageID: `docker-pullable://docker.io/shepherdjerred/temporal-worker@${DIGEST_A}`,
                  },
                ],
                initContainerStatuses: [
                  {
                    image: "busybox:1.36",
                    imageID: `docker-pullable://docker.io/library/busybox@${DIGEST_B}`,
                  },
                ],
              },
            },
          ],
        });
      }
      return Response.json({
        metadata: {},
        items: [
          {
            metadata: { namespace: "other" },
            status: {
              containerStatuses: [
                {
                  name: "worker",
                  image: "shepherdjerred/temporal-worker:sha-123",
                  imageID: `docker-pullable://docker.io/shepherdjerred/temporal-worker@${DIGEST_A}`,
                },
              ],
            },
          },
        ],
      });
    };

    const images = await listRunningClusterImagesFromApi({
      baseUrl: "https://kubernetes.default.svc",
      token: async () => "test-token",
      fetchImpl,
    });

    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain("fieldSelector=status.phase%3DRunning");
    expect(requestedUrls[1]).toContain("continue=page-2");
    expect(images).toEqual([
      {
        imageRef: `docker.io/library/busybox@${DIGEST_B}`,
        repository: "docker.io/library/busybox",
        digest: DIGEST_B,
        isFirstParty: false,
      },
      {
        imageRef: `docker.io/shepherdjerred/temporal-worker@${DIGEST_A}`,
        repository: "docker.io/shepherdjerred/temporal-worker",
        digest: DIGEST_A,
        isFirstParty: true,
        workloads: ["other/worker", "sample/worker"],
      },
    ]);
  });
});
