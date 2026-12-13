import { expect, test } from "vitest";
import catalog from "@shepherdjerred/ops-model/catalog-document.json" with { type: "json" };
import targets from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };
import imageRegistry from "@shepherdjerred/version-catalog/image-registry.json" with { type: "json" };
import opsManifest from "@shepherdjerred/ops-model/package.json" with { type: "json" };
import versionManifest from "@shepherdjerred/version-catalog/package.json" with { type: "json" };
import { readFile } from "node:fs/promises";
import {
  createImageRefreshSourcePolicy,
  IMAGE_REFRESH_POLICY_IMPLEMENTATIONS,
  ImageRefreshPolicyMismatch,
  verifyFrozenImageRefreshPolicy,
} from "./image-refresh-source-policy.ts";
import { StaleImageRefreshSource } from "./image-refresh-verifier.ts";

const policyDocuments = new Map<string, unknown>([
  ["image-targets.json", targets],
  ["image-registry.json", imageRegistry],
  ["catalog-document.json", catalog],
  ["ops-model/package.json", opsManifest],
  ["version-catalog/package.json", versionManifest],
]);

function policyDocumentResponse(url: string): Response | undefined {
  for (const [path, document] of policyDocuments) {
    if (url.includes(path)) return Response.json(document);
  }
  return undefined;
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

test("a verified policy change supersedes a frozen intent while unavailable evidence stays retryable", async () => {
  const unavailable = new Error("source unavailable");
  await expect(
    verifyFrozenImageRefreshPolicy(async () => {
      throw new ImageRefreshPolicyMismatch("bun.lock");
    }, "a".repeat(40)),
  ).rejects.toBeInstanceOf(StaleImageRefreshSource);
  await expect(
    verifyFrozenImageRefreshPolicy(async () => {
      throw unavailable;
    }, "a".repeat(40)),
  ).rejects.toBe(unavailable);
});

test("accepts only the deployed ownership policy at the exact requested revision", async () => {
  const revision = "a".repeat(40);
  const seen: string[] = [];
  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    fetch: async (input) => {
      const url = requestUrl(input);
      seen.push(url);
      const implementation = IMAGE_REFRESH_POLICY_IMPLEMENTATIONS.find(
        ([path]) => new URL(url).pathname.endsWith(`/contents/${path}`),
      );
      if (implementation !== undefined)
        return new Response(
          await readFile(
            new URL(import.meta.resolve(implementation[1])),
            "utf8",
          ),
        );
      return policyDocumentResponse(url) ?? Response.json(catalog);
    },
  });
  const policy = await reader(revision);
  expect(policy.targets).toContain("delivery");
  expect(policy.targets).toContain("redlib");
  expect(policy.owners.image("tracker")).toBe("tracker");
  expect(seen).toHaveLength(15);
  expect(seen.every((url) => url.endsWith(`?ref=${revision}`))).toBe(true);
});

test.each([
  {
    name: "changed policy dependency",
    from: '"zod@4.6.7"',
    to: '"zod@4.6.8"',
    accepted: false,
  },
  {
    name: "unrelated dependency",
    from: '    "zod": [',
    to: '    "unrelated-policy-test": ["unrelated-policy-test@1.0.0", "", {}, "sha512-unused"],\n    "zod": [',
    accepted: true,
  },
  {
    name: "changed policy patch metadata",
    from: '  "patchedDependencies": {',
    to: '  "patchedDependencies": {\n    "zod@4.6.7": "patches/zod.patch",',
    accepted: false,
  },
])(
  "checks scoped lock resolution for $name",
  async ({ from, to, accepted }) => {
    const reader = createImageRefreshSourcePolicy({
      githubToken: "test",
      fetch: async (input) => {
        const url = requestUrl(input);
        const document = policyDocumentResponse(url);
        if (document !== undefined) return document;
        if (new URL(url).pathname.endsWith("/contents/bun.lock")) {
          const lockfile = await readFile(
            new URL("../../../../../bun.lock", import.meta.url),
            "utf8",
          );
          if (!lockfile.includes(from))
            throw new Error("Missing lockfile fixture");
          return new Response(lockfile.replaceAll(from, to));
        }
        const implementation = IMAGE_REFRESH_POLICY_IMPLEMENTATIONS.find(
          ([path]) => new URL(url).pathname.endsWith(`/contents/${path}`),
        );
        if (implementation === undefined)
          throw new Error("Unexpected source path");
        const body = await readFile(
          new URL(import.meta.resolve(implementation[1])),
          "utf8",
        );
        return new Response(body);
      },
    });
    const result = reader("a".repeat(40));
    if (!accepted) {
      await expect(result).rejects.toThrow(
        "Running image policy differs from reviewed source: bun.lock",
      );
      return;
    }
    await expect(result).resolves.toBeDefined();
  },
);

test("refuses changed policy, missing credentials, and failed source reads", async () => {
  const revision = "a".repeat(40);
  await expect(
    createImageRefreshSourcePolicy({ githubToken: undefined })(revision),
  ).rejects.toThrow("credentials");
  await expect(
    createImageRefreshSourcePolicy({
      githubToken: "test",
      fetch: async () => Response.json({}),
    })(revision),
  ).rejects.toThrow("differs");
  await expect(
    createImageRefreshSourcePolicy({
      githubToken: "test",
      fetch: async () => new Response(null, { status: 503 }),
    })(revision),
  ).rejects.toThrow("unavailable");
});

test("refuses a reviewed image registry that differs from the running policy", async () => {
  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    fetch: async (input) => {
      const url = requestUrl(input);
      return Response.json(
        url.includes("image-targets.json")
          ? targets
          : url.includes("image-registry.json")
            ? {}
            : catalog,
      );
    },
  });
  await expect(reader("a".repeat(40))).rejects.toThrow(
    "Running image policy differs from reviewed source: packages/version-catalog/src/image-registry.json",
  );
});

test("refuses a reviewed implementation that differs from running ownership code", async () => {
  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    fetch: async (input) =>
      policyDocumentResponse(requestUrl(input)) ??
      new Response("different implementation"),
  });
  await expect(reader("a".repeat(40))).rejects.toThrow(
    "Running image policy differs from reviewed source: packages/delivery/src/infrastructure/image-refresh/image-refresh-source-policy.ts",
  );
});
