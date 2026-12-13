import { createHash } from "node:crypto";
import { Octokit } from "octokit";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  goldenMaintenanceFingerprint,
  imageMaintenanceFingerprint,
  maintenanceCandidates,
} from "./ci-maintenance-client.ts";
import { sourceTreeEntries } from "./ci-maintenance-source-tree.ts";

vi.mock("#config/ci-maintenance.ts", () => ({
  ciWorkspaceSeedRefreshEnabled: () => Promise.resolve(true),
  ciWorkspaceGoldenRefreshEnabled: () => Promise.resolve(true),
}));

const REPO = { owner: "shepherdjerred", repo: "monorepo" };
const API = `https://api.github.com/repos/${REPO.owner}/${REPO.repo}`;
const COMMIT = "c".repeat(40);
const NOW = new Date("2026-11-28T12:00:00Z");

type FakeNode =
  | { kind: "blob"; content: string }
  | { kind: "commit"; sha: string }
  | { kind: "tree"; children: Record<string, FakeNode> };
type FakeEntry = {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
  url?: string;
};

const blob = (content: string): FakeNode => ({ kind: "blob", content });
const gitSha = (text: string) => createHash("sha1").update(text).digest("hex");
const byPath = (a: { path: string }, b: { path: string }) =>
  a.path.localeCompare(b.path);
const dir = (children: Record<string, FakeNode>): FakeNode => ({
  kind: "tree",
  children,
});

/** A main-shaped commit: every maintenance input plus decoys around them. */
function mainCommit(options: {
  extraPatches?: number;
  playwright?: boolean;
  verifier?: Record<string, string>;
}) {
  const extra = Array.from({ length: options.extraPatches ?? 0 }, (_, i) => [
    `extra-${i.toString()}.patch`,
    blob(`extra patch ${i.toString()}\n`),
  ]);
  return dir({
    ".mise.toml": blob('[tools]\nbun = "1.3.3"\n'),
    "mise.lock": blob("[tools.bun]\nversion = '1.3.3'\n"),
    "bun.lock": blob('{ "lockfileVersion": 1 }\n'),
    "bunfig.toml": blob("[install]\nlinker = 'isolated'\n"),
    "package.json": blob('{ "name": "monorepo" }\n'),
    "README.md": blob("# monorepo\n"),
    ci: dir({
      "README.md": blob("# ci\n"),
      "ci-image": dir({
        Dockerfile: blob("FROM debian:trixie\n"),
        "entrypoint.sh": blob("#!/bin/sh\n"),
        ...Object.fromEntries(
          Object.entries(options.verifier ?? {}).map(([name, content]) => [
            name,
            blob(content),
          ]),
        ),
      }),
      ...(options.playwright === false
        ? {}
        : {
            "ci-playwright": dir({
              Dockerfile: blob("FROM mcr.microsoft.com/playwright\n"),
            }),
          }),
    }),
    patches: dir({
      "a.patch": blob("a\n"),
      "b.patch": blob("b\n"),
      nested: dir({ "c.patch": blob("c\n") }),
      ...Object.fromEntries(extra),
    }),
    packages: dir({
      app: dir({ "main.ts": blob("export {};\n"), "package.json": blob("{}") }),
      lib: dir({ "index.ts": blob("export {};\n") }),
    }),
    vendor: { kind: "commit", sha: "f".repeat(40) },
  });
}

/**
 * GitHub's git trees API over content-addressed fake objects. Any response
 * past `limit` entries is truncated, as GitHub truncates a large recursive
 * tree.
 */
function fakeGitHub(root: FakeNode, limit: number) {
  const trees = new Map<string, FakeEntry[]>();
  function store(node: FakeNode): Omit<FakeEntry, "path"> {
    if (node.kind === "commit")
      return { mode: "160000", type: "commit", sha: node.sha };
    if (node.kind === "blob") {
      const id = gitSha(`blob ${node.content}`);
      return {
        mode: "100644",
        type: "blob",
        sha: id,
        size: node.content.length,
        url: `${API}/git/blobs/${id}`,
      };
    }
    const entries = Object.keys(node.children)
      .toSorted()
      .map((name) => {
        const child = node.children[name];
        if (child === undefined) throw new Error(`No fake child ${name}`);
        return { path: name, ...store(child) };
      });
    const id = gitSha(`tree ${JSON.stringify(entries)}`);
    trees.set(id, entries);
    return {
      mode: "040000",
      type: "tree",
      sha: id,
      url: `${API}/git/trees/${id}`,
    };
  }
  const rootSha = store(root).sha;
  function listing(treeSha: string): FakeEntry[] {
    const entries = trees.get(treeSha);
    if (entries === undefined) throw new Error(`No fake tree ${treeSha}`);
    return entries;
  }
  function flatten(treeSha: string, prefix: string): FakeEntry[] {
    return listing(treeSha).flatMap((entry) => {
      const nested = { ...entry, path: `${prefix}${entry.path}` };
      return entry.type === "tree"
        ? [nested, ...flatten(entry.sha, `${nested.path}/`)]
        : [nested];
    });
  }

  const requests: { tree: string; recursive: boolean }[] = [];
  const fetch = (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === `/repos/${REPO.owner}/${REPO.repo}/pulls`)
      return Promise.resolve(Response.json([]));
    const tree = /\/git\/trees\/(?<sha>[0-9a-f]{40})$/u.exec(url.pathname)
      ?.groups?.["sha"];
    if (tree === undefined)
      return Promise.resolve(Response.json({}, { status: 404 }));
    const recursive = url.searchParams.get("recursive") === "1";
    requests.push({ tree, recursive });
    // Like GitHub, a commit SHA names that commit's root tree.
    const treeSha = tree === COMMIT ? rootSha : tree;
    const entries = recursive ? flatten(treeSha, "") : listing(treeSha);
    return Promise.resolve(
      Response.json({
        sha: treeSha,
        url: `${API}/git/trees/${treeSha}`,
        tree: entries.slice(0, limit),
        truncated: entries.length > limit,
      }),
    );
  };
  const github = new Octokit({ request: { fetch, retries: 0 } });
  return { github, requests, rootSha, listing };
}

/** What `maintenanceCandidates` fingerprinted before: the whole tree. */
async function wholeTreeFingerprints(github: Octokit) {
  const tree = await github.rest.git.getTree({
    ...REPO,
    tree_sha: COMMIT,
    recursive: "1",
  });
  expect(tree.data.truncated).toBe(false);
  return {
    tree: tree.data.tree,
    "ci-images": imageMaintenanceFingerprint(tree.data.tree),
    "workspace-golden": goldenMaintenanceFingerprint(tree.data.tree, NOW),
  };
}

async function candidateFingerprints(github: Octokit) {
  const candidates = await maintenanceCandidates(github, COMMIT);
  return Object.fromEntries(
    candidates
      .filter((candidate) =>
        ["ci-images", "workspace-golden"].includes(candidate.kind),
      )
      .map((candidate) => [candidate.kind, candidate.fingerprint]),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

test("subtree reads fingerprint a commit exactly as its whole recursive tree did", async () => {
  const fake = fakeGitHub(mainCommit({}), 100_000);
  const { tree: _tree, ...whole } = await wholeTreeFingerprints(fake.github);
  fake.requests.length = 0;

  expect(await candidateFingerprints(fake.github)).toEqual(whole);
  // The root, `ci`, `ci/ci-image` and `ci/ci-playwright` listings, each once,
  // and the recursive `patches` subtree; never the whole recursive tree.
  const tree = (path: string) => {
    const entry = path
      .split("/")
      .reduce<FakeEntry | undefined>(
        (parent, name) =>
          fake
            .listing(parent?.sha ?? fake.rootSha)
            .find((candidate) => candidate.path === name),
        undefined,
      );
    if (entry === undefined) throw new Error(`No fixture tree ${path}`);
    return entry.sha;
  };
  expect(
    fake.requests.toSorted((a, b) => a.tree.localeCompare(b.tree)),
  ).toEqual(
    [
      { tree: COMMIT, recursive: false },
      { tree: tree("ci"), recursive: false },
      { tree: tree("ci/ci-image"), recursive: false },
      { tree: tree("ci/ci-playwright"), recursive: false },
      { tree: tree("patches"), recursive: true },
    ].toSorted((a, b) => a.tree.localeCompare(b.tree)),
  );
});

test("subtree entries are the whole tree's entries at and under each input", async () => {
  const fake = fakeGitHub(mainCommit({}), 100_000);
  const { tree } = await wholeTreeFingerprints(fake.github);
  // Nested, submodule, missing, under-a-blob and duplicate inputs.
  const inputs = [
    "patches",
    "patches/nested/c.patch",
    "ci/ci-image/Dockerfile",
    "ci/ci-image",
    "vendor",
    "missing/file",
    "README.md/child",
    "package.json",
    "package.json",
  ];
  const under = (path: string) =>
    inputs.some((input) => path === input || path.startsWith(`${input}/`));
  const entries = await sourceTreeEntries(fake.github, REPO, COMMIT, inputs);
  expect(entries.toSorted(byPath)).toEqual(
    tree.filter((entry) => under(entry.path)).toSorted(byPath),
  );
});

test("inputs still fingerprint when GitHub truncates the whole recursive tree", async () => {
  const { tree: _tree, ...whole } = await wholeTreeFingerprints(
    fakeGitHub(mainCommit({}), 100_000).github,
  );
  // The production failure: main's whole tree is past the response limit.
  const fake = fakeGitHub(mainCommit({}), 20);
  const truncated = await fake.github.rest.git.getTree({
    ...REPO,
    tree_sha: COMMIT,
    recursive: "1",
  });
  expect(truncated.data.truncated).toBe(true);

  expect(await candidateFingerprints(fake.github)).toEqual(whole);
});

test("each verifier input changes only the CI image maintenance fingerprint", async () => {
  const verifier = {
    "image-refresh-verifier.mjs": "verifier",
    "image-refresh-run.mjs": "runner",
    "image-refresh-run.sh": "wrapper",
    "IMAGE_REFRESH_PUBLIC_KEY.pem": "public key",
  };
  const baseline = await candidateFingerprints(
    fakeGitHub(mainCommit({ verifier }), 100_000).github,
  );
  const absent = await candidateFingerprints(
    fakeGitHub(mainCommit({}), 100_000).github,
  );
  expect(absent["ci-images"]).not.toBe(baseline["ci-images"]);
  expect(absent["workspace-golden"]).toBe(baseline["workspace-golden"]);

  for (const name of Object.keys(verifier)) {
    const changed = await candidateFingerprints(
      fakeGitHub(
        mainCommit({ verifier: { ...verifier, [name]: "changed" } }),
        100_000,
      ).github,
    );
    expect(changed["ci-images"]).not.toBe(baseline["ci-images"]);
    expect(changed["workspace-golden"]).toBe(baseline["workspace-golden"]);
  }
});

test("a truncated input subtree fails with its path", async () => {
  const fake = fakeGitHub(mainCommit({ extraPatches: 20 }), 20);
  await expect(maintenanceCandidates(fake.github, COMMIT)).rejects.toThrow(
    `GitHub source tree patches at ${COMMIT} was truncated`,
  );
});

test("a missing input fails as it did against the whole tree", async () => {
  const fake = fakeGitHub(mainCommit({ playwright: false }), 100_000);
  const whole = await fake.github.rest.git.getTree({
    ...REPO,
    tree_sha: COMMIT,
    recursive: "1",
  });
  expect(() => imageMaintenanceFingerprint(whole.data.tree)).toThrow(
    "Missing CI image input ci/ci-playwright/Dockerfile",
  );
  await expect(maintenanceCandidates(fake.github, COMMIT)).rejects.toThrow(
    "Missing CI image input ci/ci-playwright/Dockerfile",
  );
});
