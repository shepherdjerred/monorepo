import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { createImageRefreshDigestVerifier } from "./image-refresh-registry.ts";

const id = "00000000-0000-4000-8000-000000000001";
const singleManifest = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: { digest: `sha256:${"c".repeat(64)}` },
  layers: [],
});
const manifestDigest = `sha256:${createHash("sha256").update(singleManifest).digest("hex")}`;

test("resolves the request candidate tag and hashes the registry manifest", async () => {
  const digest = manifestDigest;
  const transport = vi.fn(
    async (_url: string | URL) => new Response(singleManifest),
  );
  const verify = createImageRefreshDigestVerifier(
    id,
    { username: "reader", token: "test-token" },
    transport,
  );
  await verify("shepherdjerred/delivery", digest);
  expect(String(transport.mock.calls[0]?.[0])).toContain(
    `/manifests/candidate-${id}`,
  );
  await expect(
    verify("shepherdjerred/delivery", `sha256:${"a".repeat(64)}`),
  ).rejects.toThrow("differs");
  await expect(verify("attacker/repo", digest)).rejects.toThrow("Invalid");
});

test("uses scoped pull-only credentials for a private challenge and rejects a wrong repository scope", async () => {
  const digest = manifestDigest;
  let calls = 0;
  const transport = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.host === "auth.docker.io") {
      expect(url.searchParams.get("scope")).toBe(
        "repository:shepherdjerred/delivery:pull",
      );
      expect(new Headers(init?.headers).get("authorization")).toMatch(
        /^Basic /u,
      );
      return Response.json({ token: "scoped-pull-token" });
    }
    if (calls++ === 0)
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate":
            'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:shepherdjerred/delivery:pull"',
        },
      });
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer scoped-pull-token",
    );
    return new Response(singleManifest);
  });
  const verify = createImageRefreshDigestVerifier(
    id,
    { username: "reader", token: "test-token" },
    transport,
  );
  await verify("shepherdjerred/delivery", digest);
  const hostile = vi.fn(
    async () =>
      new Response(null, {
        status: 401,
        headers: {
          "www-authenticate":
            'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:shepherdjerred/other:pull"',
        },
      }),
  );
  await expect(
    createImageRefreshDigestVerifier(
      id,
      { username: "reader", token: "test-token" },
      hostile,
    )("shepherdjerred/delivery", digest),
  ).rejects.toThrow("unapproved token scope");
  expect(hostile).toHaveBeenCalledTimes(1);
  const hostileRealm = vi.fn(
    async () =>
      new Response(null, {
        status: 401,
        headers: {
          "www-authenticate":
            'Bearer realm="https://attacker.example/token",service="registry.docker.io",scope="repository:shepherdjerred/delivery:pull"',
        },
      }),
  );
  await expect(
    createImageRefreshDigestVerifier(
      id,
      { username: "reader", token: "test-token" },
      hostileRealm,
    )("shepherdjerred/delivery", digest),
  ).rejects.toThrow("unapproved token scope");
  expect(hostileRealm).toHaveBeenCalledTimes(1);
});

test("derives platform runtime digests from the verified registry index", async () => {
  const platformDigest = `sha256:${"d".repeat(64)}`;
  const manifest = JSON.stringify({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      {
        digest: platformDigest,
        platform: { architecture: "amd64", os: "linux" },
      },
      {
        digest: `sha256:${"e".repeat(64)}`,
        platform: { architecture: "unknown", os: "unknown" },
      },
    ],
  });
  const digest = `sha256:${createHash("sha256").update(manifest).digest("hex")}`;
  const verify = createImageRefreshDigestVerifier(
    id,
    { username: "reader", token: "test-token" },
    async () => new Response(manifest),
  );
  expect(await verify("shepherdjerred/delivery", digest)).toEqual([
    platformDigest,
  ]);
});
