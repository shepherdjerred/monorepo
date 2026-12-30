import type {
  RankedRenovateUpdate,
  RenovateRankingSnapshot,
  RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { run } from "./index.ts";
import { reconcile } from "./reconcile.ts";

const baseSha = "a".repeat(40);
const filePath = "packages/wiki/package.json";
const target: RenovateTarget = {
  manager: "bun",
  datasource: "npm",
  packageName: "astro-mermaid",
  filePath,
  currentValue: "^2.1.0",
  currentVersion: "2.2.0",
  currentDigest: null,
  targetValue: "^2.1.0",
  targetVersion: "2.2.1",
  digest: null,
};
const candidate: RankedRenovateUpdate = {
  id: "wiki",
  name: "wiki",
  ecosystem: "npm",
  targets: [target],
  urgency: "low",
  effort: "s",
  needed: true,
  rationale: "Update lock",
  evidenceUrls: [],
  bake: { state: "ready", eligibleAt: null, reason: "Old enough" },
  blockers: [],
};

function snapshot(
  ...candidates: RankedRenovateUpdate[]
): RenovateRankingSnapshot {
  return {
    baseSha,
    scannedAt: "2026-12-30T00:00:00Z",
    coverage: "complete",
    warnings: [],
    candidates,
  };
}

function tree(files: Record<string, string>) {
  return (file: string) => Promise.resolve(files[file]);
}

function bunFiles(
  packages: Record<string, string[]>,
  spec = "^2.1.0",
  root = {},
  name = target.packageName,
) {
  const workspace = { name: "@example/wiki", dependencies: { [name]: spec } };
  const lock = {
    lockfileVersion: 1,
    workspaces: { "": {}, "packages/wiki": workspace },
    packages,
    ...root,
  };
  return {
    "package.json": JSON.stringify(root),
    [filePath]: JSON.stringify(workspace),
    "bun.lock": JSON.stringify(lock),
  };
}

test("a dropped lock-only change fails even when the root and a nested copy already match", async () => {
  const packages = {
    "astro-mermaid": ["astro-mermaid@2.2.1"],
    "nested/astro-mermaid": ["astro-mermaid@2.2.1"],
    "@example/wiki/astro-mermaid": ["astro-mermaid@2.2.0"],
  };
  const input = snapshot(candidate);
  const replay = await reconcile(input, tree(bunFiles(packages)), {
    baseSha,
    decisions: { wiki: { status: "applied", evidence: "Previously green PR" } },
  });
  expect(replay.counts.unresolved).toBe(1);
  expect(replay.rows[0]?.errors?.[0]).toContain("astro-mermaid@2.2.0");
  packages["@example/wiki/astro-mermaid"] = ["astro-mermaid@2.2.1"];
  const verified = await reconcile(input, tree(bunFiles(packages)));
  expect(verified.counts.applied).toBe(1);
});

test("newly aged replacements still require an exact resolution", async () => {
  const input = snapshot(candidate);
  const read = tree(bunFiles({ "astro-mermaid": ["astro-mermaid@2.2.2"] }));
  const check = (replacementVersion: string) =>
    reconcile(input, read, {
      baseSha,
      decisions: {
        wiki: {
          status: "superseded",
          evidence: "Registry publication checked",
          replacementVersion,
        },
      },
    });
  const matched = await check("2.2.2");
  const missed = await check("2.2.3");
  expect(matched.counts.superseded).toBe(1);
  expect(missed.counts.unresolved).toBe(1);
  await expect(check("2.2.0")).rejects.toThrow("Invalid replacement");
});

test("an early advisory needs applicability evidence even if the lock matches", async () => {
  const input = snapshot({
    ...candidate,
    securityAdvisory: { ids: ["test"], source: "osv", maxSeverity: "HIGH" },
    bake: { ...candidate.bake, latestReleaseAt: "2026-12-29T00:00:00Z" },
  });
  const read = tree(bunFiles({ "astro-mermaid": ["astro-mermaid@2.2.1"] }));
  const first = await reconcile(input, read);
  expect(first.counts.unresolved).toBe(1);
  const confirmed = await reconcile(input, read, {
    baseSha,
    decisions: {
      wiki: {
        status: "applied",
        evidence: "Dec 29 fixes the enabled renderer",
      },
    },
  });
  expect(confirmed.counts.applied).toBe(1);
});

test("npm aliases check the upstream name and integrity, plus workspace declaration sync", async () => {
  const input = snapshot({
    ...candidate,
    targets: [
      {
        ...target,
        packageName: "alias",
        lookupName: target.packageName,
        digest: "sha512-new",
      },
    ],
  });
  const files = bunFiles(
    { alias: ["astro-mermaid@2.2.1", "", "", "sha512-new"] },
    "npm:astro-mermaid@2.2.1",
    {},
    "alias",
  );
  const applied = await reconcile(input, tree(files));
  expect(applied.counts.applied).toBe(1);
  files["bun.lock"] = files["bun.lock"].replace("sha512-new", "sha512-old");
  const stale = await reconcile(input, tree(files));
  expect(stale.rows[0]?.errors?.[0]).toContain("integrity");
  files[filePath] = files[filePath].replace("2.2.1", "2.2.0");
  const mismatch = await reconcile(input, tree(files));
  expect(mismatch.rows[0]?.errors?.[0]).toContain("workspace declaration");
});

test.each(["catalog", "overrides"])(
  "root %s must reach every resolution",
  async (key) => {
    const input = snapshot({
      ...candidate,
      targets: [
        {
          ...target,
          manager: key === "catalog" ? "custom.jsonata" : "bun",
          filePath: "package.json",
        },
      ],
    });
    const packages = {
      "astro-mermaid": ["astro-mermaid@2.2.1"],
      "@example/wiki/astro-mermaid": ["astro-mermaid@2.2.0"],
    };
    const root = { [key]: { "astro-mermaid": "2.2.1" } };
    const stale = await reconcile(
      input,
      tree(bunFiles(packages, "catalog:", root)),
    );
    expect(stale.counts.unresolved).toBe(1);
    packages["@example/wiki/astro-mermaid"] = ["astro-mermaid@2.2.1"];
    const updated = await reconcile(
      input,
      tree(bunFiles(packages, "catalog:", root)),
    );
    expect(updated.counts.applied).toBe(1);
  },
);

test("a Python direct pin cannot hide stale locked platform markers", async () => {
  const targets = ["requirements.txt", "requirements.lock.txt"].map((file) => ({
    ...target,
    filePath: file,
    manager: "pip_requirements",
    datasource: "pypi",
    packageName: "demo-tool",
  }));
  const report = await reconcile(
    snapshot({ ...candidate, targets }),
    tree({
      "requirements.txt": "demo-tool==2.2.1",
      "requirements.lock.txt":
        "demo_tool==2.2.1 ; sys_platform == 'linux'\nDemo.Tool==2.2.0 ; sys_platform == 'win32'",
    }),
  );
  expect(report.counts.unresolved).toBe(1);
  expect(report.rows[0]?.errors).toEqual([
    "requirements.lock.txt (demo-tool): found 2.2.0, expected 2.2.1",
  ]);
});

test("verified tagged images supersede older digest alternatives only when the exact digest matches", async () => {
  const file = "packages/version-catalog/src/catalog.json";
  const digest = "sha256:" + "1".repeat(64);
  const image = {
    ...target,
    filePath: file,
    manager: "custom.regex",
    datasource: "docker",
    packageName: "demo-pin",
    lookupName: "demo",
    registryUrl: "https://docker.io/",
    targetValue: "2.2.1",
    digest,
  };
  const input = snapshot(
    { ...candidate, targets: [image] },
    {
      ...candidate,
      id: "digest",
      targets: [{ ...image, targetVersion: null, targetValue: "2.2.0" }],
    },
  );
  const catalog = JSON.stringify({
    $schema: "schema.json",
    schemaVersion: 1,
    entries: [
      {
        management: {
          managed: true,
          datasource: "docker",
          packageName: "demo",
          registryUrl: "https://docker.io",
          versioning: "docker",
        },
        category: "upstream",
        artifactType: "image",
        name: "demo-pin",
        value: "2.2.1@" + digest,
      },
      {
        management: {
          managed: true,
          datasource: "docker",
          registryUrl: "https://docker.io",
          versioning: "docker",
        },
        category: "upstream",
        artifactType: "image",
        name: "demo",
        value: "2.2.1-glibc@sha256:" + "3".repeat(64),
      },
    ],
  });
  const applied = await reconcile(input, tree({ [file]: catalog }));
  expect(applied.counts).toMatchObject({
    candidates: 2,
    applied: 1,
    superseded: 1,
    unresolved: 0,
  });
  const mismatch = tree({
    [file]: catalog.replace(digest, "sha256:" + "2".repeat(64)),
  });
  const stale = await reconcile(input, mismatch);
  expect(stale.counts.unresolved).toBe(2);
  const moved = await reconcile(
    input,
    tree({ [file]: catalog.replace("docker.io", "quay.io") }),
  );
  expect(moved.counts.unresolved).toBe(2);
  const advisory = {
    ...candidate,
    securityAdvisory: { ids: ["test"], source: "osv", maxSeverity: "HIGH" },
  } satisfies RankedRenovateUpdate;
  const unpinned = snapshot({
    ...advisory,
    targets: [{ ...image, digest: null }],
  });
  const decision = {
    baseSha,
    decisions: {
      wiki: {
        status: "applied",
        evidence: "Verified in the upstream registry for the affected service",
        verifiedImage: { digest, publishedAt: "2026-12-29T00:00:00Z" },
      },
    },
  };
  const read = tree({ [file]: catalog });
  const missing = await reconcile(unpinned, read);
  const verified = await reconcile(unpinned, read, decision);
  const wrong = await reconcile(unpinned, mismatch, decision);
  expect(missing.counts.unresolved).toBe(1);
  expect(verified.counts.applied).toBe(1);
  expect(wrong.counts.unresolved).toBe(1);
  await expect(
    reconcile(snapshot({ ...advisory, targets: [image] }), read, decision),
  ).rejects.toThrow("Invalid registry evidence");
  decision.decisions.wiki.verifiedImage.publishedAt = "2027-01-01T00:00:00Z";
  await expect(reconcile(unpinned, read, decision)).rejects.toThrow(
    "Invalid registry evidence",
  );
});

test.each([true, false])(
  "source pins verify their tag and require missing digest evidence (managed %s)",
  async (managed) => {
    const file = "packages/version-catalog/src/catalog.json";
    const digest = managed ? "a".repeat(40) : "sha256:" + "b".repeat(64);
    const source = {
      ...target,
      filePath: file,
      packageName: "example/tool",
      manager: "custom.regex",
      datasource: "github-releases",
      targetValue: "2.2.1",
    };
    const catalog = JSON.stringify({
      $schema: "schema.json",
      schemaVersion: 1,
      entries: [
        {
          name: source.packageName,
          management: managed
            ? { managed, datasource: source.datasource, versioning: "semver" }
            : { managed },
          category: "upstream",
          artifactType: "source",
          value: source.targetValue + "@" + digest,
        },
      ],
    });
    const read = tree({ [file]: catalog });
    const input = snapshot({ ...candidate, targets: [source] });
    const evidence = {
      baseSha,
      decisions: {
        wiki: { status: "applied", evidence: "release checksum verified" },
      },
    };
    const missing = await reconcile(input, read);
    const verified = await reconcile(input, read, evidence);
    const stale = await reconcile(
      input,
      tree({ [file]: catalog.replace("2.2.1", "2.2.0") }),
      evidence,
    );
    const ranked = snapshot({ ...candidate, targets: [{ ...source, digest }] });
    const match = await reconcile(ranked, read);
    const mismatch = await reconcile(
      ranked,
      tree({ [file]: catalog.replace(digest, "c".repeat(40)) }),
      evidence,
    );
    expect(missing.counts.unresolved).toBe(1);
    expect(verified.counts.applied).toBe(1);
    expect(stale.counts.unresolved).toBe(1);
    expect(match.counts.applied).toBe(1);
    expect(mismatch.counts.unresolved).toBe(1);
  },
);

test("Helm index digests are separate from the catalog version", async () => {
  const file = "packages/version-catalog/src/catalog.json";
  const pin = {
    ...target,
    filePath: file,
    packageName: "demo",
    manager: "custom.regex",
    datasource: "helm",
    targetValue: "2.2.1",
    digest: "a".repeat(64),
  };
  const catalog = JSON.stringify({
    $schema: "schema.json",
    schemaVersion: 1,
    entries: [
      {
        name: pin.packageName,
        management: {
          managed: true,
          datasource: pin.datasource,
          versioning: "semver",
        },
        category: "upstream",
        artifactType: "helm-chart",
        value: pin.targetValue,
      },
    ],
  });
  const input = snapshot({ ...candidate, targets: [pin] });
  const match = await reconcile(input, tree({ [file]: catalog }));
  const stale = await reconcile(
    input,
    tree({ [file]: catalog.replace("2.2.1", "2.2.0") }),
  );
  expect(match.counts.applied).toBe(1);
  expect(stale.counts.unresolved).toBe(1);
});

test("manual targets and advisories require decisions while waiting routine alternatives stay separate", async () => {
  const manual = {
    ...candidate,
    targets: [{ ...target, manager: "cargo", filePath: "Cargo.toml" }],
    manualBlockers: ["local build"],
  };
  const waiting: RankedRenovateUpdate = {
    ...manual,
    id: "young",
    bake: { state: "waiting", eligibleAt: null, reason: "too new" },
  };
  const input = snapshot(manual, waiting, {
    ...waiting,
    id: "advisory",
    securityAdvisory: { ids: ["test"], source: "osv", maxSeverity: "HIGH" },
  });
  const read = tree({ "Cargo.toml": "[package]" });
  const initial = await reconcile(input, read);
  expect(initial.counts).toMatchObject({ unresolved: 2, policyHolds: 1 });
  const decisions = {
    wiki: {
      status: "applied",
      evidence: "Cargo.lock resolves 2.2.1, verified cargo tree",
    },
    advisory: {
      status: "held",
      evidence: "adapter unused",
      reevaluateWhen: "adapter enabled",
    },
  };
  const report = await reconcile(input, read, { baseSha, decisions });
  expect(report.advisoryCounts).toEqual({
    reviewed: 1,
    accelerated: 0,
    held: 1,
    unresolved: 0,
  });
  expect(report.counts).toMatchObject({ applied: 1, held: 1, unresolved: 0 });
  await expect(
    reconcile(input, read, { baseSha: "wrong", decisions }),
  ).rejects.toThrow("different baseline");
  await expect(
    reconcile(input, read, { baseSha, decisions: { unknown: decisions.wiki } }),
  ).rejects.toThrow("Unknown");
  await expect(
    reconcile(input, read, {
      baseSha,
      decisions: { wiki: { status: "held", evidence: " " } },
    }),
  ).rejects.toThrow();
});

test("capture is exclusive and replay exits nonzero on an unresolved target", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "reconcile-"));
  const log = vi.spyOn(console, "log").mockReturnValue();
  const table = vi.spyOn(console, "table").mockReturnValue();
  try {
    const source = path.join(dir, "raw.json");
    const baseline = path.join(dir, "baseline.json");
    const decisions = path.join(dir, "decisions.json");
    await Bun.write(source, JSON.stringify(snapshot(candidate)));
    const capture = ["--baseline", source, "--capture", baseline];
    expect(await run(capture)).toBe(0);
    await expect(run(capture)).rejects.toThrow();
    const replay = ["--baseline", baseline];
    expect(await run(replay)).toBe(1);
    expect(table).toHaveBeenCalled();
    await Bun.write(
      decisions,
      JSON.stringify({
        baseSha,
        decisions: {
          wiki: {
            status: "held",
            evidence: "missing workspace",
            reevaluateWhen: "workspace restored",
          },
        },
      }),
    );
    expect(await run([...replay, "--decisions", decisions, "--json"])).toBe(0);
    expect(log).toHaveBeenLastCalledWith(
      expect.stringContaining('"unresolved":0'),
    );
  } finally {
    table.mockRestore();
    log.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});
