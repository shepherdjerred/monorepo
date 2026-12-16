import { describe, expect, test } from "vitest";
import {
  checkDigestExists,
  extractDockerEntries,
  getRegistryInfo,
  parseImageRef,
  type DockerCatalogEntry,
} from "./check-docker-images.ts";

const DIGEST = "a".repeat(64);

describe("check-docker-images", () => {
  test("extracts all digest-pinned image entries from the live version catalog", () => {
    const entries = extractDockerEntries();
    expect(entries.length).toBeGreaterThan(40);
    const managed = entries.filter((entry) => entry.isManaged);
    expect(managed.length).toBeGreaterThan(40);
    for (const entry of managed) {
      const ref = parseImageRef(entry);
      expect(
        ref,
        `expected managed catalog image ${entry.key} (${entry.registryUrl}) to resolve`,
      ).toBeDefined();
    }
  });

  test("resolves docker.io, ghcr.io subpaths, quay.io, and factory.talos.dev", () => {
    expect(
      parseImageRef({
        key: "docker.io/library/swift",
        value: `6.4.3-jammy@sha256:${DIGEST}`,
        registryUrl: "https://docker.io",
        packageName: "library/swift",
        isManaged: true,
      }),
    ).toEqual({
      registry: "docker.io",
      repository: "library/swift",
      digest: DIGEST,
    });

    expect(
      parseImageRef({
        key: "alpine",
        value: `3.21@sha256:${DIGEST}`,
        registryUrl: "https://docker.io",
        isManaged: true,
      }),
    ).toEqual({
      registry: "docker.io",
      repository: "library/alpine",
      digest: DIGEST,
    });

    expect(
      parseImageRef({
        key: "recyclarr",
        value: `8.8.1@sha256:${DIGEST}`,
        registryUrl: "https://ghcr.io/recyclarr",
        isManaged: true,
      }),
    ).toEqual({
      registry: "ghcr.io/recyclarr",
      repository: "recyclarr/recyclarr",
      digest: DIGEST,
    });

    expect(
      parseImageRef({
        key: "siderolabs/installer-torvalds",
        value: `v1.14.8@sha256:${DIGEST}`,
        registryUrl: "https://factory.talos.dev",
        packageName: "metal-installer-secureboot/abc123",
        isManaged: true,
      }),
    ).toEqual({
      registry: "factory.talos.dev",
      repository: "metal-installer-secureboot/abc123",
      digest: DIGEST,
    });

    expect(getRegistryInfo("https://unknown.example.com")).toBeUndefined();
  });

  test("skips unmanaged entries without making network requests", async () => {
    let called = false;
    const result = await checkDigestExists(
      {
        key: "itzg/minecraft-server-java17-archive",
        value: `2026.9.1@sha256:${DIGEST}`,
        registryUrl: "",
        isManaged: false,
      },
      {
        fetchFn: () => {
          called = true;
          return Promise.reject(new Error("should not fetch"));
        },
      },
    );
    expect(result.status).toBe("skip");
    expect(called).toBe(false);
  });

  test("authenticates and verifies manifests on token-backed registries", async () => {
    const requests: string[] = [];
    const entry: DockerCatalogEntry = {
      key: "stashapp/stash",
      value: `v0.32.0@sha256:${DIGEST}`,
      registryUrl: "https://docker.io",
      isManaged: true,
    };
    const result = await checkDigestExists(entry, {
      fetchFn: (url) => {
        requests.push(url);
        if (url.startsWith("https://auth.docker.io/token")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            statusText: "OK",
            json: () => Promise.resolve({ token: "test-token" }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () => Promise.resolve({}),
        });
      },
    });
    expect(result.status).toBe("ok");
    expect(requests).toEqual([
      "https://auth.docker.io/token?scope=repository:stashapp/stash:pull&service=registry.docker.io",
      `https://registry-1.docker.io/v2/stashapp/stash/manifests/sha256:${DIGEST}`,
    ]);
  });

  test("verifies tokenless OCI registries (factory.talos.dev) directly and reports 404 failures", async () => {
    const requests: string[] = [];
    const entry: DockerCatalogEntry = {
      key: "siderolabs/installer-liskov",
      value: `v1.14.8@sha256:${DIGEST}`,
      registryUrl: "https://factory.talos.dev",
      packageName: "metal-installer-secureboot/def456",
      isManaged: true,
    };
    const okResult = await checkDigestExists(entry, {
      fetchFn: (url) => {
        requests.push(url);
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () => Promise.resolve({}),
        });
      },
    });
    expect(okResult.status).toBe("ok");
    expect(requests).toEqual([
      `https://factory.talos.dev/v2/metal-installer-secureboot/def456/manifests/sha256:${DIGEST}`,
    ]);

    const failResult = await checkDigestExists(entry, {
      fetchFn: () =>
        Promise.resolve({
          ok: false,
          status: 404,
          statusText: "Not Found",
          json: () => Promise.resolve({}),
        }),
    });
    expect(failResult.status).toBe("fail");
    expect(failResult.message).toContain("404");
  });
});
