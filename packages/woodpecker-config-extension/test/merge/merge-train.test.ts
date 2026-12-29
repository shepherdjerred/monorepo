import { describe, expect, test, vi } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";
import { createApp } from "#src/app.ts";
import { MergeTrainRejectedError } from "#src/errors.ts";
import {
  mergeTrainSelection,
  parseTrainCommitTrailers,
} from "#src/merge-train.ts";
import { DISABLED_PERFORMANCE } from "#src/performance-config.ts";
import { mergeTrainBaseCommands } from "#src/pipeline/git-history.ts";
import { PipelineSchema } from "#src/schemas.ts";
import fixture from "#test-fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };
import { TEST_IMAGES } from "#test-identity";
import {
  ConfigResponseSchema,
  createSignedConfigRequest,
  createTestSigningKeyPair,
  TEST_CATALOG_JSON,
} from "#test-signed-request";

const MERGE_BOT =
  MERGE_RELEASE.stage === "prepared"
    ? "shepherdjerred-merge[bot]"
    : MERGE_RELEASE.appLogin;
const BASE_SHA = "a".repeat(40);
const TRAIN_SHA = "f".repeat(40);
const PR1_SHA = "1".repeat(40);
const PR2_SHA = "2".repeat(40);

const { publicKey, privateKey } = createTestSigningKeyPair();
const CATALOG_JSON = TEST_CATALOG_JSON;

const RELEASE_ONLY_SECRETS = [
  "DOCKERHUB_USERNAME",
  "DOCKERHUB_PUBLISH_TOKEN",
  "DOCKERHUB_READ_CONFIG_JSON",
  "NPM_TOKEN",
  "CHARTMUSEUM_USERNAME",
  "CHARTMUSEUM_PASSWORD",
  "DELIVERY_ARCHIVE_PUBLISHER_ACCESS_KEY_ID",
  "DELIVERY_ARCHIVE_PUBLISHER_SECRET_ACCESS_KEY",
  "SEAWEEDFS_SITES_ACCESS_KEY_ID",
  "ARGOCD_AUTH_TOKEN",
];

function trainMessage(overrides?: {
  trainId?: string;
  attempt?: number;
  baseSha?: string;
  members?: readonly { pr: number; headSha: string }[];
  extraLine?: string;
}): string {
  const trainId = overrides?.trainId ?? "MT-42";
  const attempt = overrides?.attempt ?? 1;
  const baseSha = overrides?.baseSha ?? BASE_SHA;
  const members = overrides?.members ?? [
    { pr: 6101, headSha: PR1_SHA },
    { pr: 6102, headSha: PR2_SHA },
  ];
  const trailers = [
    `Merge-Train: ${trainId}`,
    `Train-Attempt: ${String(attempt)}`,
    `Base-Sha: ${baseSha}`,
    ...members.map(
      (member) => `Member-PR: #${String(member.pr)}@${member.headSha}`,
    ),
    ...(overrides?.extraLine === undefined ? [] : [overrides.extraLine]),
  ];
  return `merge-train(${trainId}): verify ${String(members.length)} PR(s) onto ${baseSha.slice(0, 10)}\n\n${trailers.join("\n")}`;
}

function trainPipeline(overrides: Record<string, unknown> = {}) {
  return PipelineSchema.parse({
    ...fixture.pipeline,
    event: "push",
    branch: "merge-train/MT-42-a1",
    ref: "refs/heads/merge-train/MT-42-a1",
    refspec: "",
    commit: TRAIN_SHA,
    author: MERGE_BOT,
    sender: MERGE_BOT,
    from_fork: false,
    pr_draft: false,
    forge_url: `https://github.com/shepherdjerred/monorepo/commit/${TRAIN_SHA}`,
    changed_files: [],
    ...overrides,
  });
}

type MockPull = {
  readonly number: number;
  readonly headSha: string;
  readonly headRef?: string;
  readonly baseRef?: string;
  readonly author?: string;
  readonly state?: string;
  readonly merged?: boolean;
  readonly mergedAt?: string | null;
  readonly fork?: boolean;
  readonly approvedSha?: string;
  readonly files?: readonly string[];
};

function buildMockPullResponse(pull: MockPull | undefined): Response {
  if (pull === undefined) return new Response("not found", { status: 404 });
  return Response.json({
    number: pull.number,
    state: pull.state ?? "open",
    merged: pull.merged ?? false,
    merged_at: pull.mergedAt ?? null,
    user: { login: pull.author ?? "shepherdjerred" },
    head: {
      ref: pull.headRef ?? `feat/pr-${String(pull.number)}`,
      sha: pull.headSha,
      repo: {
        id: pull.fork === true ? 999 : 1,
        full_name:
          pull.fork === true ? "outsider/monorepo" : "shepherdjerred/monorepo",
      },
    },
    base: {
      ref: pull.baseRef ?? "main",
      sha: BASE_SHA,
      repo: { id: 1, full_name: "shepherdjerred/monorepo" },
    },
  });
}

function buildMockReviewResponse(pull: MockPull | undefined): Response {
  if (pull === undefined) return new Response("not found", { status: 404 });
  return Response.json(
    pull.approvedSha === undefined
      ? []
      : [
          {
            id: 1,
            state: "APPROVED",
            submitted_at: "2026-12-20T00:00:00Z",
            user: { login: "shepherdjerred" },
            commit_id: pull.approvedSha,
          },
        ],
  );
}

function buildMockCompareResponse(
  changedFiles: readonly string[] | "truncated" | "diverged" | undefined,
): Response {
  if (changedFiles === "diverged") {
    return Response.json({
      status: "diverged",
      merge_base_commit: { sha: "d".repeat(40) },
      files: [{ filename: "packages/toolkit/src/index.ts" }],
    });
  }
  if (changedFiles === "truncated") {
    return Response.json({
      status: "ahead",
      merge_base_commit: { sha: BASE_SHA },
      files: Array.from({ length: 300 }, (_, i) => ({
        filename: `packages/toolkit/src/file-${String(i)}.ts`,
      })),
    });
  }
  const files = changedFiles ?? [
    "packages/homelab/src/example.ts",
    "packages/toolkit/src/handlers/pr.ts",
  ];
  return Response.json({
    status: "ahead",
    merge_base_commit: { sha: BASE_SHA },
    files: files.map((filename) => ({ filename })),
  });
}

function createGitHubMock(options: {
  readonly commitSha?: string;
  readonly parents?: readonly string[];
  readonly message?: string;
  readonly pulls?: readonly MockPull[];
  readonly changedFiles?: readonly string[] | "truncated" | "diverged";
}) {
  const commitSha = options.commitSha ?? TRAIN_SHA;
  const parents = options.parents ?? [BASE_SHA];
  const message = options.message ?? trainMessage();
  const pulls = options.pulls ?? [
    { number: 6101, headSha: PR1_SHA, author: "shepherdjerred" },
    { number: 6102, headSha: PR2_SHA, author: "derrej" },
  ];
  const pullByNumber = new Map(pulls.map((pull) => [pull.number, pull]));

  return (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const prefix = "/repos/shepherdjerred/monorepo";
    if (!url.pathname.startsWith(prefix)) {
      return Promise.resolve(new Response("not found", { status: 404 }));
    }
    const path = url.pathname.slice(prefix.length);

    if (path === `/git/commits/${commitSha}`) {
      return Promise.resolve(
        Response.json({
          sha: commitSha,
          message,
          parents: parents.map((sha) => ({ sha })),
        }),
      );
    }
    const filesMatch = /^\/pulls\/(\d+)\/files$/u.exec(path);
    if (filesMatch?.[1] !== undefined) {
      const pull = pullByNumber.get(Number(filesMatch[1]));
      if (pull?.files === undefined) {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      const perPage = Number(url.searchParams.get("per_page") ?? "100");
      const page = Number(url.searchParams.get("page") ?? "1");
      const start = (page - 1) * perPage;
      const slice = pull.files.slice(start, start + perPage);
      return Promise.resolve(
        Response.json(slice.map((filename) => ({ filename }))),
      );
    }
    const reviewMatch = /^\/pulls\/(\d+)\/reviews$/u.exec(path);
    if (reviewMatch?.[1] !== undefined) {
      return Promise.resolve(
        buildMockReviewResponse(pullByNumber.get(Number(reviewMatch[1]))),
      );
    }
    const pullMatch = /^\/pulls\/(\d+)$/u.exec(path);
    if (pullMatch?.[1] !== undefined) {
      return Promise.resolve(
        buildMockPullResponse(pullByNumber.get(Number(pullMatch[1]))),
      );
    }
    if (path === `/compare/${BASE_SHA}...${commitSha}`) {
      return Promise.resolve(buildMockCompareResponse(options.changedFiles));
    }
    return Promise.resolve(
      new Response(`Unexpected GitHub path ${path}`, { status: 404 }),
    );
  };
}

async function signedRequest(overrides: Record<string, unknown> = {}) {
  return createSignedConfigRequest(privateKey, {
    event: "push",
    branch: "merge-train/MT-42-a1",
    ref: "refs/heads/merge-train/MT-42-a1",
    refspec: "",
    commit: TRAIN_SHA,
    author: MERGE_BOT,
    sender: MERGE_BOT,
    from_fork: false,
    pr_draft: false,
    forge_url: `https://github.com/shepherdjerred/monorepo/commit/${TRAIN_SHA}`,
    changed_files: [],
    ...overrides,
  });
}

function createTrainApp(
  github: ReturnType<typeof createGitHubMock>,
  options?: {
    readonly sourceCache?: boolean;
    readonly mergeTrainFirstEnabled?: boolean;
    readonly ramWorkspace?: boolean;
    readonly automationHeadApproved?: boolean;
  },
) {
  const imageFetcher = vi.fn((file: string) =>
    Promise.resolve(
      file.endsWith("catalog.json") ? CATALOG_JSON : `sha256:${"a".repeat(64)}`,
    ),
  );
  const changedBase = vi.fn(() => Promise.resolve(undefined));
  const verifyBase = vi.fn(() => Promise.resolve(undefined));
  const imageReleaseBase = vi.fn(() => Promise.resolve(undefined));
  const deliveryPublicationEnabled = vi.fn(() => Promise.resolve(true));
  const sourceCacheEnabled = vi.fn(() =>
    Promise.resolve(options?.sourceCache === true),
  );
  const cancelSupersededPr = vi.fn(() => Promise.resolve());
  const cancelSupersededMain = vi.fn(() => Promise.resolve());
  const app = createApp({
    publicKey: () => Promise.resolve(publicKey),
    trustedGateImage: TEST_IMAGES.base,
    imageFetcher,
    compareChangedFiles: () => Promise.resolve(undefined),
    changedBase,
    verifyBase,
    imageReleaseBase,
    deliveryPublicationEnabled,
    sourceCacheEnabled,
    ...(options?.mergeTrainFirstEnabled === undefined
      ? {}
      : {
          mergeTrainFirstEnabled: () =>
            Promise.resolve(options.mergeTrainFirstEnabled === true),
        }),
    ...(options?.ramWorkspace === undefined
      ? {}
      : {
          performanceOptions: () =>
            Promise.resolve({
              ...DISABLED_PERFORMANCE,
              ramWorkspace: options.ramWorkspace === true,
            }),
        }),
    ...(options?.automationHeadApproved === undefined
      ? {}
      : {
          automationHeadApproved: () =>
            Promise.resolve(options.automationHeadApproved === true),
        }),
    cancelSupersededPr,
    cancelSupersededMain,
    mergeTrainSelection: (pipeline) =>
      mergeTrainSelection(pipeline, "gh-token", github),
  });
  return {
    app,
    imageFetcher,
    compareChangedFiles: () => Promise.resolve(undefined),
    changedBase,
    verifyBase,
    imageReleaseBase,
    deliveryPublicationEnabled,
    sourceCacheEnabled,
    cancelSupersededPr,
    cancelSupersededMain,
  };
}

describe("merge-train protocol and trailer validation", () => {
  test("parses valid merge-train commit trailers and rejects malformed ones", () => {
    const parsed = parseTrainCommitTrailers(trainMessage());
    expect(parsed).toEqual({
      trainId: "MT-42",
      attempt: 1,
      baseSha: BASE_SHA,
      members: [
        { pr: 6101, headSha: PR1_SHA },
        { pr: 6102, headSha: PR2_SHA },
      ],
    });

    expect(() => parseTrainCommitTrailers("no trailer block")).toThrow(
      MergeTrainRejectedError,
    );
    expect(() =>
      parseTrainCommitTrailers(
        trainMessage({
          members: [
            { pr: 6101, headSha: PR1_SHA },
            { pr: 6101, headSha: PR2_SHA },
          ],
        }),
      ),
    ).toThrow("Duplicate Member-PR");
    expect(() =>
      parseTrainCommitTrailers(trainMessage({ members: [] })),
    ).toThrow("Incomplete");
    expect(
      parseTrainCommitTrailers(
        trainMessage({
          members: Array.from({ length: 30 }, (_, i) => ({
            pr: 7000 + i,
            headSha: PR1_SHA,
          })),
        }),
      ).members,
    ).toHaveLength(30);
    expect(() =>
      parseTrainCommitTrailers(
        trainMessage({
          members: Array.from({ length: 31 }, (_, i) => ({
            pr: 7000 + i,
            headSha: PR1_SHA,
          })),
        }),
      ),
    ).toThrow("out-of-bounds");
    expect(() =>
      parseTrainCommitTrailers(
        trainMessage({ extraLine: "Signed-off-by: attacker" }),
      ),
    ).toThrow("Unexpected trailer");
    expect(() => mergeTrainBaseCommands("not-a-sha", "members")).toThrow(
      "Invalid",
    );
  });
});

async function signedTrainConfigs(
  app: ReturnType<typeof createTrainApp>["app"],
) {
  const response = await app.request(await signedRequest());
  expect(response.status).toBe(200);
  return ConfigResponseSchema.parse(await response.json()).configs;
}

function workflowData(
  configs: readonly { readonly name: string; readonly data: string }[],
  key: string,
): string | undefined {
  return configs.find((item) => item.name === `.woodpecker/${key}.yaml`)?.data;
}

const APP_AUDITS = ["scout-design-audit-app-1", "scout-design-audit-app-2"];
const SITE_AUDITS = ["scout-design-audit-public", "scout-design-audit-docs"];

function expectResources(
  configs: Parameters<typeof workflowData>[0],
  key: string,
  cpu: number,
  gib: number,
) {
  const requests = {
    cpu: Number.isInteger(cpu) ? String(cpu) : `${String(cpu * 1000)}m`,
    memory: `${String(gib)}Gi`,
    "ephemeral-storage": "2Gi",
  };
  const limits =
    key === "verify"
      ? { cpu: "12", memory: "24Gi", "ephemeral-storage": "40Gi" }
      : { cpu: "8", memory: "12Gi", "ephemeral-storage": "20Gi" };
  expect(parse(workflowData(configs, key) ?? ""), key).toMatchObject({
    steps: [
      { backend_options: { kubernetes: { resources: { requests, limits } } } },
    ],
  });
  return { cpu, gib };
}

function expectStandardAudits(configs: Parameters<typeof workflowData>[0]) {
  expectResources(configs, "verify", 7, 20);
  for (const key of APP_AUDITS) expectResources(configs, key, 1.75, 4);
  for (const key of SITE_AUDITS) expectResources(configs, key, 1.5, 4);
}

function expectTwoTrainsFit(configs: Parameters<typeof workflowData>[0]) {
  const verify = expectResources(configs, "verify", 6, 17);
  const group = [
    verify,
    ...APP_AUDITS.map((key) => expectResources(configs, key, 1.5, 3)),
    ...SITE_AUDITS.map((key) => expectResources(configs, key, 1.25, 4)),
  ];
  const cpu = 2 * group.reduce((n, pod) => n + pod.cpu, 0);
  const gib = 2 * group.reduce((n, pod) => n + pod.gib, 0);
  expect(cpu).toBeLessThanOrEqual(23);
  expect(gib).toBeLessThanOrEqual(62);
  expect(Math.floor(23 / verify.cpu)).toBe(3);
  expect(Math.floor(62 / verify.gib)).toBe(3);
}

function expectRoutedLabels(
  workflowYaml: string | undefined,
  pool: string,
  priority: string,
  label: string,
): void {
  expect(workflowYaml, label).toBeDefined();
  expect(parse(workflowYaml ?? ""), label).toMatchObject({
    labels: {
      backend: "kubernetes",
      "ci-pool": pool,
      "kueue.x-k8s.io/priority-class": priority,
    },
  });
}

const BROWSER_WORKFLOWS = [
  "playwright-e2e",
  "playwright-apps-e2e",
  "playwright-media-e2e",
] as const;

describe("Woodpecker merge-train HTTP verification mode", () => {
  test("merge-train-staging/* returns empty configs immediately without forge or image reads", async () => {
    const github = vi.fn(createGitHubMock({}));
    const harness = createTrainApp(github);
    for (const author of [MERGE_BOT, "shepherdjerred"]) {
      const response = await harness.app.request(
        await signedRequest({
          branch: "merge-train-staging/MT-42-a1",
          ref: "refs/heads/merge-train-staging/MT-42-a1",
          author,
          sender: MERGE_BOT,
        }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ configs: [] });
    }
    expect(github).not.toHaveBeenCalled();
    expect(harness.imageFetcher).not.toHaveBeenCalled();
    expect(harness.changedBase).not.toHaveBeenCalled();
    expect(harness.verifyBase).not.toHaveBeenCalled();
    expect(harness.cancelSupersededMain).not.toHaveBeenCalled();
  });

  test("valid merge-train/MT-42-a1 push emits PR-tier verification steps + ci-complete with zero main secrets", async () => {
    const github = createGitHubMock({});
    const harness = createTrainApp(github, { sourceCache: true });

    const response = await harness.app.request(await signedRequest());
    expect(response.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await response.json());
    const verify = workflowData(configs, "verify");
    expect(verify).toBeDefined();
    expect(verify).toContain(`test "$$(git rev-parse HEAD^)" = ${BASE_SHA}`);
    expect(verify).toContain(`export CI_CHANGED_BASE=${BASE_SHA}`);
    expect(verify).toContain(`CI_CHANGED_BASE: ${BASE_SHA}`);
    expect(verify).toContain("TURBO_TEAM: monorepo");
    expect(verify).toContain("GRADLE_BUILD_CACHE_USERNAME: ci-main");
    expect(verify).toContain("woodpecker-source-main:/woodpecker/source-cache");
    for (const name of ["verify", "train-gates", "pr-dryrun", "semgrep"]) {
      expect(workflowData(configs, name), name).toContain(
        "CI_SOURCE_COMPACT: train",
      );
    }
    expectRoutedLabels(verify, "main", "ci-main", "verify");
    expect(parse(verify ?? "")).toMatchObject({
      steps: [
        {
          backend_options: {
            kubernetes: {
              resources: { requests: { cpu: "7", memory: "20Gi" } },
            },
          },
        },
      ],
    });
    expect(workflowData(configs, "train-gates")).toContain(
      "scripts/ci/train-gates/index.ts",
    );
    const attribution = workflowData(configs, "train-gates");
    expectRoutedLabels(attribution, "pr", "ci-main", "train-gates");
    expect(attribution).toContain(
      "woodpecker-source-main:/woodpecker/source-cache",
    );
    expectRoutedLabels(
      workflowData(configs, "semgrep"),
      "pr-light",
      "ci-main",
      "semgrep",
    );
    expectRoutedLabels(
      workflowData(configs, "pr-dryrun"),
      "main",
      "ci-main",
      "pr-dryrun",
    );

    const complete = workflowData(configs, "ci-complete");
    expect(complete).toBeDefined();
    expect(complete).toContain("ci/woodpecker/push/verify");
    expect(complete).toContain("ci/woodpecker/push/pr-dryrun");
    expect(complete).toContain("ci/woodpecker/push/train-gates");
    expect(complete).not.toContain("ci/woodpecker/pr/verify");
    expectRoutedLabels(complete, "completion", "ci-main", "ci-complete");
    expect(parse(complete ?? "")).toMatchObject({ skip_clone: true });

    // Zero default-branch publication steps or release secrets.
    for (const forbiddenStep of [
      "images",
      "helm-push",
      "delivery-publish",
      "sites",
      "scout-site-archives",
      "tofu-archives",
      "npm-package-archives",
      "release-please",
      "publish",
    ]) {
      expect(
        workflowData(configs, forbiddenStep),
        forbiddenStep,
      ).toBeUndefined();
    }
    const allYaml = configs.map((entry) => entry.data).join("\n");
    for (const secret of RELEASE_ONLY_SECRETS) {
      expect(allYaml, secret).not.toContain(secret);
    }

    // Never consults deliveryPublication flag or main base/supersession APIs.
    expect(harness.deliveryPublicationEnabled).not.toHaveBeenCalled();
    expect(harness.changedBase).not.toHaveBeenCalled();
    expect(harness.verifyBase).not.toHaveBeenCalled();
    expect(harness.cancelSupersededPr).not.toHaveBeenCalled();
    expect(harness.cancelSupersededMain).not.toHaveBeenCalled();
  });

  test("truncated or diverged comparison falls back to full PR-tier graph without main publication", async () => {
    for (const mode of ["truncated", "diverged"] as const) {
      const github = createGitHubMock({ changedFiles: mode });
      const { app } = createTrainApp(github);
      const configs = await signedTrainConfigs(app);
      const names = configs.map((entry) => entry.name);
      expect(names).toContain(".woodpecker/verify.yaml");
      expect(names).toContain(".woodpecker/playwright-e2e.yaml");
      expect(names).toContain(".woodpecker/ci-complete.yaml");
      expect(names).not.toContain(".woodpecker/images.yaml");
      expect(names).not.toContain(".woodpecker/delivery-publish.yaml");
    }
  });

  test("300-file truncated compare unions paginated member PR files and avoids false playwright-e2e selection", async () => {
    const pr1Files = Array.from(
      { length: 210 },
      (_, i) => `packages/toolkit/src/file-${String(i)}.ts`,
    );
    const pr2Files = Array.from(
      { length: 150 },
      (_, i) => `packages/homelab/src/file-${String(i)}.ts`,
    );
    const runTruncatedTrain = async (extraPr1Files: readonly string[]) => {
      const github = createGitHubMock({
        changedFiles: "truncated",
        pulls: [
          {
            number: 6101,
            headSha: PR1_SHA,
            author: "shepherdjerred",
            files: [...pr1Files, ...extraPr1Files],
          },
          {
            number: 6102,
            headSha: PR2_SHA,
            author: "derrej",
            files: pr2Files,
          },
        ],
      });
      const response = await createTrainApp(github).app.request(
        await signedRequest(),
      );
      expect(response.status).toBe(200);
      return ConfigResponseSchema.parse(await response.json()).configs.map(
        (entry) => entry.name,
      );
    };

    const names = await runTruncatedTrain([]);
    expect(names).toContain(".woodpecker/verify.yaml");
    expect(names).toContain(".woodpecker/pr-dryrun.yaml");
    for (const key of BROWSER_WORKFLOWS)
      expect(names, key).not.toContain(`.woodpecker/${key}.yaml`);

    // When a member PR in a >300-file train actually changes ci/ci-playwright/**,
    // the browser workflows are still selected.
    const pwNames = await runTruncatedTrain(["ci/ci-playwright/Dockerfile"]);
    for (const key of BROWSER_WORKFLOWS)
      expect(pwNames, key).toContain(`.woodpecker/${key}.yaml`);
  });

  test("a browser image promotion splits the suites across three workflows that ci-complete waits for", async () => {
    // One pod cannot run every suite uncached within 30 minutes (AI-2194).
    const github = createGitHubMock({
      changedFiles: ["ci/ci-playwright/DIGEST", "ci/ci-playwright/STATE.json"],
    });
    const { app } = createTrainApp(github, { sourceCache: true });
    const configs = await signedTrainConfigs(app);
    const complete = workflowData(configs, "ci-complete");
    for (const [key, partition] of [
      ["playwright-e2e", "primary"],
      ["playwright-apps-e2e", "apps"],
      ["playwright-media-e2e", "media"],
    ] as const) {
      const workflow = workflowData(configs, key);
      expect(workflow, key).toContain(`--partition ${partition}`);
      expect(parse(workflow ?? ""), key).toMatchObject({
        steps: [
          {
            backend_options: {
              kubernetes: {
                resources: { requests: { cpu: "3", memory: "4Gi" } },
              },
            },
          },
        ],
      });
      expect(workflow, key).toContain(`export CI_CHANGED_BASE=${BASE_SHA}`);
      expect(complete, key).toContain(`ci/woodpecker/push/${key}`);
      expect(workflow?.includes("CI_SOURCE_COMPACT: train"), key).toBe(
        partition !== "primary",
      );
    }
  });
});

describe("Woodpecker merge-train security boundaries", () => {
  test.each([
    {
      label: "non-bot owner sender",
      overrides: { author: "shepherdjerred", sender: "shepherdjerred" },
    },
    {
      label: "agent account sender",
      overrides: { author: "derrej", sender: "derrej" },
    },
    {
      label: "repository automation bot sender",
      overrides: {
        author: "long-summer-intern[bot]",
        sender: "long-summer-intern[bot]",
      },
    },
    {
      label: "external attacker sender",
      overrides: { author: "mallory", sender: "mallory" },
    },
    {
      label: "manual trigger on merge-train ref",
      overrides: { event: "manual", sender: "" },
    },
    {
      label: "mismatched ref",
      overrides: { ref: "refs/heads/main" },
    },
    {
      label: "invalid merge-train branch name",
      overrides: {
        branch: "merge-train/not-a-train",
        ref: "refs/heads/merge-train/not-a-train",
      },
    },
  ])(
    "forged or non-bot push ($label) fails closed with 403",
    async ({ overrides }) => {
      const github = vi.fn(createGitHubMock({}));
      const { app, imageFetcher } = createTrainApp(github);
      const response = await app.request(await signedRequest(overrides));
      expect(response.status).toBe(403);
      expect(github).not.toHaveBeenCalled();
      expect(imageFetcher).not.toHaveBeenCalled();
    },
  );

  test.each([
    {
      label: "mismatched Base-Sha vs commit parent",
      mock: { parents: ["b".repeat(40)] },
    },
    {
      label: "merge commit with two parents",
      mock: { parents: [BASE_SHA, PR1_SHA] },
    },
    {
      label: "mismatched Merge-Train ID vs branch",
      mock: { message: trainMessage({ trainId: "MT-99" }) },
    },
    {
      label: "mismatched Train-Attempt vs branch",
      mock: { message: trainMessage({ attempt: 2 }) },
    },
    {
      label: "untrusted member PR author",
      mock: {
        pulls: [
          { number: 6101, headSha: PR1_SHA, author: "shepherdjerred" },
          { number: 6102, headSha: PR2_SHA, author: "mallory" },
        ],
      },
    },
    {
      label: "closed member PR",
      mock: {
        pulls: [
          { number: 6101, headSha: PR1_SHA, state: "closed" },
          { number: 6102, headSha: PR2_SHA },
        ],
      },
    },
    {
      label: "already-merged member PR",
      mock: {
        pulls: [
          { number: 6101, headSha: PR1_SHA, merged: true },
          { number: 6102, headSha: PR2_SHA },
        ],
      },
    },
    {
      label: "stale member PR head SHA",
      mock: {
        pulls: [
          { number: 6101, headSha: "9".repeat(40) },
          { number: 6102, headSha: PR2_SHA },
        ],
      },
    },
    {
      label: "fork member PR",
      mock: {
        pulls: [
          { number: 6101, headSha: PR1_SHA, fork: true },
          { number: 6102, headSha: PR2_SHA },
        ],
      },
    },
  ])(
    "invalid train metadata ($label) fails closed with 403",
    async ({ mock }) => {
      const { app, imageFetcher } = createTrainApp(createGitHubMock(mock));
      const response = await app.request(await signedRequest());
      expect(response.status).toBe(403);
      expect(imageFetcher).not.toHaveBeenCalled();
    },
  );
});

describe("Woodpecker merge-train cache and trust isolation", () => {
  test("a single PR using the isolated cache keeps separate train attribution", async () => {
    const { app } = createTrainApp(
      createGitHubMock({
        message: trainMessage({ members: [{ pr: 6101, headSha: PR1_SHA }] }),
        pulls: [
          { number: 6101, headSha: PR1_SHA, author: "long-summer-intern[bot]" },
        ],
      }),
    );
    const configs = await signedTrainConfigs(app);
    expect(workflowData(configs, "verify")).toContain(
      "TURBO_TEAM: monorepo-pull-request",
    );
    expect(workflowData(configs, "train-gates")).toBeDefined();
    expect(workflowData(configs, "ci-complete")).toContain(
      "ci/woodpecker/push/train-gates",
    );
  });

  test("unapproved Renovate member PR downgrades train to credentialless without ci-complete, and still rejects later untrusted member", async () => {
    const unapproved = createGitHubMock({
      changedFiles: ["package.json"],
      pulls: [
        { number: 6101, headSha: PR1_SHA, author: "renovate[bot]" },
        { number: 6102, headSha: PR2_SHA, author: "shepherdjerred" },
      ],
    });
    const { app } = createTrainApp(unapproved, { sourceCache: true });
    const configs = await signedTrainConfigs(app);
    expectResources(configs, "verify", 7, 20);
    expect(configs.map((entry) => entry.name)).not.toContain(
      ".woodpecker/ci-complete.yaml",
    );
    const verify = configs.find(
      (entry) => entry.name === ".woodpecker/verify.yaml",
    );
    expect(verify?.data).toContain(
      `test "$$(git rev-parse HEAD^)" = ${BASE_SHA}`,
    );
    expect(verify?.data).not.toContain("TURBO_TOKEN");
    expect(verify?.data).not.toContain("woodpecker-source-");
    expect(parse(verify?.data ?? "")).toMatchObject({
      labels: {
        backend: "kubernetes",
        "ci-pool": "pr",
        "kueue.x-k8s.io/priority-class": "ci-ready",
      },
    });
    expect(configs.every((entry) => !entry.data.includes("secrets:"))).toBe(
      true,
    );

    // An unapproved Renovate member cannot short-circuit validation of a later
    // untrusted member PR.
    const mixedWithUntrusted = createGitHubMock({
      pulls: [
        { number: 6101, headSha: PR1_SHA, author: "renovate[bot]" },
        { number: 6102, headSha: PR2_SHA, author: "mallory" },
      ],
    });
    await expect(
      mergeTrainSelection(trainPipeline(), "gh-token", mixedWithUntrusted),
    ).rejects.toThrow(MergeTrainRejectedError);
  });

  test("approved Renovate or owner-bot member PR runs PR verification in isolated pull-request cache", async () => {
    for (const member of [
      {
        number: 6101,
        headSha: PR1_SHA,
        author: "renovate[bot]",
        approvedSha: PR1_SHA,
      },
      {
        number: 6101,
        headSha: PR1_SHA,
        author: "long-summer-intern[bot]",
      },
    ]) {
      const github = createGitHubMock({
        changedFiles: ["package.json"],
        pulls: [
          member,
          { number: 6102, headSha: PR2_SHA, author: "shepherdjerred" },
        ],
      });
      const { app } = createTrainApp(github, { sourceCache: true });
      const configs = await signedTrainConfigs(app);
      expectStandardAudits(configs);
      const verify = configs.find(
        (entry) => entry.name === ".woodpecker/verify.yaml",
      );
      expect(verify?.data).toContain("TURBO_TEAM: monorepo-pull-request");
      expect(verify?.data).toContain("TURBO_REMOTE_CACHE_SIGNATURE_KEY_PR");
      expect(verify?.data).toContain(
        "GRADLE_BUILD_CACHE_USERNAME: ci-pull-request",
      );
      expect(verify?.data).toContain("GRADLE_BUILD_CACHE_READ_PASSWORD");
      expect(verify?.data).not.toContain("GRADLE_BUILD_CACHE_WRITE_PASSWORD");
      expect(verify?.data).toContain(
        "woodpecker-source-pr:/woodpecker/source-cache",
      );
      expect(verify?.data).not.toContain("woodpecker-source-main");
      expect(
        configs.some(({ data }) => data.includes("CI_SOURCE_COMPACT: train")),
      ).toBe(false);
      expect(configs.map((entry) => entry.name)).toContain(
        ".woodpecker/ci-complete.yaml",
      );
    }
  });
});

async function signedPrRequest(overrides: Record<string, unknown> = {}) {
  return createSignedConfigRequest(privateKey, {
    event: "pull_request",
    branch: "main",
    ref: "refs/pull/6101/head",
    refspec: "feat/pr-6101:main",
    commit: PR1_SHA,
    author: "shepherdjerred",
    sender: "shepherdjerred",
    from_fork: false,
    pr_draft: false,
    changed_files: [
      "package.json",
      "packages/homelab/src/example.ts",
      "packages/toolkit/src/handlers/pr.ts",
    ],
    ...overrides,
  });
}

function signedTrainForPath(path: string) {
  return signedTrainConfigs(
    createTrainApp(createGitHubMock({ changedFiles: [path] })).app,
  );
}

test("keeps the standard requests for partial Scout audits and leaf trains", async () => {
  const sites = await signedTrainForPath(
    "packages/astro-opengraph-images/src/index.ts",
  );
  expectPairedSites(sites);
  expectResources(sites, "verify", 7, 20);
  for (const key of SITE_AUDITS) expectResources(sites, key, 1.5, 4);
  for (const key of APP_AUDITS)
    expect(workflowData(sites, key)).toBeUndefined();
  const app = await signedTrainForPath(
    "packages/scout-for-lol/packages/app/src/index.ts",
  );
  expectResources(app, "verify", 7, 20);
  for (const key of APP_AUDITS) expectResources(app, key, 1.75, 4);
  for (const key of SITE_AUDITS) expect(workflowData(app, key)).toBeUndefined();
  const leaf = await signedTrainForPath("packages/orange/src/index.ts");
  expectResources(leaf, "verify", 4, 10);
});

describe("Merge-Train-First PR skip mode", () => {
  test.each([
    { label: "pull_request push", overrides: {} },
    {
      label: "ready_for_review metadata transition",
      overrides: {
        event: "pull_request_metadata",
        event_reason: ["ready_for_review"],
        pr_draft: false,
      },
    },
  ])(
    "skips trusted ready PR ($label) with empty configs and cleans up superseded PR pipelines",
    async ({ overrides }) => {
      const harness = createTrainApp(createGitHubMock({}), {
        mergeTrainFirstEnabled: true,
        sourceCache: true,
      });
      const response = await harness.app.request(
        await signedPrRequest(overrides),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ configs: [] });
      expect(harness.cancelSupersededPr).toHaveBeenCalledTimes(1);
      expect(harness.imageFetcher).not.toHaveBeenCalled();
      expect(harness.sourceCacheEnabled).not.toHaveBeenCalled();
      expect(harness.changedBase).not.toHaveBeenCalled();
      expect(harness.verifyBase).not.toHaveBeenCalled();
      expect(harness.imageReleaseBase).not.toHaveBeenCalled();
    },
  );

  test("preserves draft-preflight on draft PRs when mergeTrainFirstEnabled is true", async () => {
    const harness = createTrainApp(createGitHubMock({}), {
      mergeTrainFirstEnabled: true,
    });
    const response = await harness.app.request(
      await signedPrRequest({ pr_draft: true }),
    );
    expect(response.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await response.json());
    expect(configs.map((entry) => entry.name)).toEqual([
      ".woodpecker/draft-preflight.yaml",
    ]);
    expect(harness.cancelSupersededPr).toHaveBeenCalledTimes(1);
  });

  test("preserves credentialless verification for untrusted PRs when mergeTrainFirstEnabled is true", async () => {
    const harness = createTrainApp(createGitHubMock({}), {
      mergeTrainFirstEnabled: true,
      automationHeadApproved: false,
    });
    const response = await harness.app.request(
      await signedPrRequest({
        author: "renovate[bot]",
        sender: "renovate[bot]",
      }),
    );
    expect(response.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await response.json());
    expect(configs.map((entry) => entry.name).toSorted()).toEqual([
      ".woodpecker/semgrep.yaml",
      ".woodpecker/trivy.yaml",
      ".woodpecker/verify.yaml",
    ]);
    expect(configs.every((entry) => !entry.data.includes("secrets:"))).toBe(
      true,
    );
    expect(harness.cancelSupersededPr).not.toHaveBeenCalled();
  });

  test("preserves full PR verification on manual CI_FULL_PR_VERIFY=1 opt-in", async () => {
    const harness = createTrainApp(createGitHubMock({}), {
      mergeTrainFirstEnabled: true,
    });
    const response = await harness.app.request(
      await signedPrRequest({ variables: { CI_FULL_PR_VERIFY: "1" } }),
    );
    expect(response.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await response.json());
    const names = configs.map((entry) => entry.name);
    expectStandardAudits(configs);
    expect(names).toContain(".woodpecker/verify.yaml");
    expect(workflowData(configs, "verify")).not.toContain(
      "CI_VERIFY_FAIL_FAST",
    );
    expect(names).toContain(".woodpecker/semgrep.yaml");
    expect(names).toContain(".woodpecker/trivy.yaml");
    expect(names).toContain(".woodpecker/pr-dryrun.yaml");
    expect(names).toContain(".woodpecker/ci-complete.yaml");
    expect(harness.cancelSupersededPr).toHaveBeenCalledTimes(1);
  });

  test("preserves full train verification on pr-ram at ci-main with train-first enabled", async () => {
    const harness = createTrainApp(
      createGitHubMock({
        changedFiles: [
          "package.json",
          "packages/homelab/src/example.ts",
          "packages/toolkit/src/handlers/pr.ts",
        ],
      }),
      {
        mergeTrainFirstEnabled: true,
        ramWorkspace: true,
      },
    );
    const response = await harness.app.request(await signedRequest());
    expect(response.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await response.json());

    expectRoutedLabels(
      workflowData(configs, "verify"),
      "pr-ram",
      "ci-main",
      "verify",
    );
    expectRoutedLabels(
      workflowData(configs, "train-gates"),
      "pr",
      "ci-main",
      "train-gates",
    );
    for (const key of ["semgrep", "trivy"]) {
      expectRoutedLabels(
        workflowData(configs, key),
        "pr-light",
        "ci-main",
        key,
      );
    }
    for (const key of [
      "scout-design-audit-app-1",
      "scout-design-audit-app-2",
      "scout-design-audit-public",
    ]) {
      expectRoutedLabels(workflowData(configs, key), "pr", "ci-main", key);
    }
    for (const key of ["pr-dryrun", "scout-design-audit-docs"]) {
      expectRoutedLabels(workflowData(configs, key), "main", "ci-main", key);
    }
    expectPairedSites(configs);
    expectTwoTrainsFit(configs);
    const complete = workflowData(configs, "ci-complete");
    expectRoutedLabels(complete, "completion", "ci-main", "ci-complete");
    expect(parse(complete ?? "")).toMatchObject({ skip_clone: true });
    expect(workflowData(configs, "images")).toBeUndefined();
    expect(workflowData(configs, "delivery-publish")).toBeUndefined();
    const allYaml = configs.map((entry) => entry.data).join("\n");
    for (const secret of RELEASE_ONLY_SECRETS) {
      expect(allYaml, secret).not.toContain(secret);
    }
    const VerifyEnvSchema = z.object({
      steps: z.array(
        z.object({
          environment: z.record(z.string(), z.string()).optional(),
        }),
      ),
    });
    const multiVerify = VerifyEnvSchema.parse(
      parse(workflowData(configs, "verify") ?? ""),
    );
    expect(multiVerify.steps[0]?.environment?.["CI_VERIFY_FAIL_FAST"]).toBe(
      "1",
    );

    const singleHarness = createTrainApp(
      createGitHubMock({
        message: trainMessage({
          members: [{ pr: 6101, headSha: PR1_SHA }],
        }),
        pulls: [{ number: 6101, headSha: PR1_SHA, author: "shepherdjerred" }],
        changedFiles: ["packages/toolkit/src/handlers/pr.ts"],
      }),
      { mergeTrainFirstEnabled: true, ramWorkspace: true },
    );
    const singleResponse = await singleHarness.app.request(
      await signedRequest(),
    );
    expect(singleResponse.status).toBe(200);
    const singleConfigs = ConfigResponseSchema.parse(
      await singleResponse.json(),
    ).configs;
    const singleYaml = workflowData(singleConfigs, "verify");
    expectRoutedLabels(singleYaml, "pr-ram", "ci-main", "verify");
    expect(singleYaml).toContain(
      `test "$$(git rev-parse HEAD^)" = ${BASE_SHA}`,
    );
    expect(singleYaml).toContain(`export CI_CHANGED_BASE=${BASE_SHA}`);
    expect(singleYaml).toContain("bun --no-install run verify");
    const singleVerify = VerifyEnvSchema.parse(parse(singleYaml ?? ""));
    expect(singleVerify.steps[0]?.environment?.["CI_VERIFY_FAIL_FAST"]).toBe(
      "1",
    );
    expect(singleConfigs.map(({ name }) => name)).toContain(
      ".woodpecker/ci-complete.yaml",
    );
    expect(workflowData(singleConfigs, "train-gates")).toBeUndefined();
    const singleComplete = workflowData(singleConfigs, "ci-complete");
    expect(singleComplete).toContain("ci/woodpecker/push/verify");
    expect(singleComplete).not.toContain("ci/woodpecker/push/train-gates");
  });
});

function expectPairedSites(configs: Parameters<typeof workflowData>[0]): void {
  for (const [site, part] of [
    ["public", "1-1"],
    ["docs", "2-2"],
  ] as const) {
    const siteJob = workflowData(configs, `scout-design-audit-${site}`);
    expect(siteJob).toContain("SCOUT_DESIGN_AUDIT_SURFACES=public,docs");
    expect(siteJob).toContain(`SCOUT_DESIGN_AUDIT_SHARDS=${part}`);
  }
}
