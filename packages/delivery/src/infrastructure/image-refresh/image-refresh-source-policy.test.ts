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

const rootPackageUrl = new URL("../../../../../package.json", import.meta.url);
const rootLockfileUrl = new URL("../../../../../bun.lock", import.meta.url);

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

async function readPolicyImplementation(url: string): Promise<string> {
  const implementation = IMAGE_REFRESH_POLICY_IMPLEMENTATIONS.find(([path]) =>
    new URL(url).pathname.endsWith(`/contents/${path}`),
  );
  if (implementation === undefined) throw new Error("Unexpected source path");
  return readFile(new URL(import.meta.resolve(implementation[1])), "utf8");
}

function createPolicyFetcher(overrides: Readonly<Record<string, string>> = {}) {
  return async (input: string | URL | Request) => {
    const url = requestUrl(input);
    const document = policyDocumentResponse(url);
    if (document !== undefined) return document;
    const pathname = new URL(url).pathname;
    for (const [path, body] of Object.entries(overrides)) {
      if (pathname.endsWith(`/contents/${path}`)) return new Response(body);
    }
    return new Response(await readPolicyImplementation(url));
  };
}

function createLocalPolicyReader(
  overrides: Readonly<Record<string, string>> = {},
) {
  return async (path: string, specifier: string) =>
    overrides[path] ??
    readFile(new URL(import.meta.resolve(specifier)), "utf8");
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`Expected ${label} object`);
  return { ...value };
}

function mutateRootManifest(
  raw: string,
  mutate: (manifest: Record<string, unknown>) => void,
): string {
  const manifest = requireRecord(JSON.parse(raw), "root package.json");
  mutate(manifest);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function stripJsonBlock(text: string, key: string): string {
  const pattern = new RegExp(`\\n  "${key}": \\{[\\s\\S]*?\\n  \\},`, "u");
  if (!pattern.test(text)) throw new Error(`Missing lockfile block: ${key}`);
  return text.replace(pattern, "");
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
  {
    name: "unrelated override in bun.lock",
    from: '"dompurify": "3.5.0"',
    to: '"dompurify": "3.5.1"',
    accepted: true,
  },
  {
    name: "policy-closure override in bun.lock",
    from: '  "overrides": {',
    to: '  "overrides": {\n    "zod": "4.6.8",',
    accepted: false,
  },
])(
  "checks scoped lock resolution for $name",
  async ({ from, to, accepted }) => {
    const lockfile = await readFile(rootLockfileUrl, "utf8");
    if (!lockfile.includes(from)) throw new Error("Missing lockfile fixture");
    const reader = createImageRefreshSourcePolicy({
      githubToken: "test",
      fetch: createPolicyFetcher({
        "bun.lock": lockfile.replaceAll(from, to),
      }),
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

test("accepts projected running package.json and bun.lock against full reviewed root files", async () => {
  const fullPackage = await readFile(rootPackageUrl, "utf8");
  const fullLockfile = await readFile(rootLockfileUrl, "utf8");
  const unrelatedOverrides = ["dompurify", "js-yaml", "linkify-it", "satteri"];
  const projectedPackage = mutateRootManifest(fullPackage, (manifest) => {
    const overrides = requireRecord(manifest["overrides"], "overrides");
    const filtered: Record<string, unknown> = {};
    for (const [name, version] of Object.entries(overrides)) {
      if (!unrelatedOverrides.includes(name)) filtered[name] = version;
    }
    manifest["overrides"] = filtered;
    delete manifest["patchedDependencies"];
  });
  const projectedLockfile = unrelatedOverrides.reduce(
    (text, name) =>
      text.replace(new RegExp(`\\n    "${name}": "[^"]+",`, "u"), ""),
    stripJsonBlock(fullLockfile, "patchedDependencies"),
  );

  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    readLocalFile: createLocalPolicyReader({
      "package.json": projectedPackage,
      "bun.lock": projectedLockfile,
    }),
    fetch: createPolicyFetcher(),
  });
  await expect(reader("a".repeat(40))).resolves.toBeDefined();
});

test("normalizes empty, null, and omitted non-policy overrides and patches to match", async () => {
  const fullPackage = await readFile(rootPackageUrl, "utf8");
  const emptyPatchedPackage = mutateRootManifest(fullPackage, (manifest) => {
    manifest["patchedDependencies"] = {};
  });
  const omittedPatchedPackage = mutateRootManifest(fullPackage, (manifest) => {
    delete manifest["patchedDependencies"];
  });
  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    readLocalFile: createLocalPolicyReader({
      "package.json": omittedPatchedPackage,
    }),
    fetch: createPolicyFetcher({
      "package.json": emptyPatchedPackage,
    }),
  });
  await expect(reader("a".repeat(40))).resolves.toBeDefined();
});

test.each([
  {
    name: "policy-closure override added",
    mutate: (manifest: Record<string, unknown>) => {
      manifest["overrides"] = {
        ...requireRecord(manifest["overrides"], "overrides"),
        zod: "4.6.8",
      };
    },
  },
  {
    name: "existing policy-closure override modified",
    mutate: (manifest: Record<string, unknown>) => {
      manifest["overrides"] = {
        ...requireRecord(manifest["overrides"], "overrides"),
        postcss: "8.5.34",
      };
    },
  },
  {
    name: "policy-closure patchedDependencies added",
    mutate: (manifest: Record<string, unknown>) => {
      manifest["patchedDependencies"] = {
        ...requireRecord(
          manifest["patchedDependencies"],
          "patchedDependencies",
        ),
        "zod@4.6.7": "patches/zod@4.6.7.patch",
      };
    },
  },
  {
    name: "catalog changed",
    mutate: (manifest: Record<string, unknown>) => {
      manifest["catalog"] = {
        ...requireRecord(manifest["catalog"], "catalog"),
        zod: "^4.6.8",
      };
    },
  },
  {
    name: "catalogs changed",
    mutate: (manifest: Record<string, unknown>) => {
      manifest["catalogs"] = { extra: { zod: "^4.6.7" } };
    },
  },
  {
    name: "trustedDependencies changed",
    mutate: (manifest: Record<string, unknown>) => {
      const trusted = manifest["trustedDependencies"];
      if (!Array.isArray(trusted))
        throw new TypeError("Expected trustedDependencies array");
      manifest["trustedDependencies"] = [...trusted, "extra-trusted-pkg"];
    },
  },
])("rejects reviewed package.json when $name", async ({ mutate }) => {
  const fullPackage = await readFile(rootPackageUrl, "utf8");
  const mutatedPackage = mutateRootManifest(fullPackage, mutate);
  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    fetch: createPolicyFetcher({
      "package.json": mutatedPackage,
    }),
  });
  await expect(reader("a".repeat(40))).rejects.toThrow(
    "Running image policy differs from reviewed source: package.json",
  );
});

test("refuses unverified patch content even when both lockfiles list the same policy patch", async () => {
  const fullLockfile = await readFile(rootLockfileUrl, "utf8");
  const patchedLockfile = fullLockfile.replace(
    '  "patchedDependencies": {',
    '  "patchedDependencies": {\n    "zod@4.6.7": "patches/zod.patch",',
  );
  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    readLocalFile: createLocalPolicyReader({ "bun.lock": patchedLockfile }),
    fetch: createPolicyFetcher({ "bun.lock": patchedLockfile }),
  });
  await expect(reader("a".repeat(40))).rejects.toThrow(
    "Image policy dependency resolution unavailable: bun.lock",
  );
});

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
  await expect(reader("a".repeat(40))).rejects.toMatchObject({
    code: "POLICY_MISMATCH",
    message:
      "Running image policy differs from reviewed source: packages/version-catalog/src/image-registry.json",
  });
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
