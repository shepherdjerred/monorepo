import { describe, expect, test, vi } from "vitest";
import { parse } from "yaml";
import { IMAGE_TARGET_REGISTRY } from "@shepherdjerred/ops-model/images/image-targets.ts";
import { createApp } from "#src/app.ts";
import { mergeTrainSelection } from "#src/merge-train.ts";
import { BROWSER_WORKFLOWS } from "#src/pipeline/lanes/playwright.ts";
import { TRAIN_IMAGE_SMOKE_INCLUDE } from "#src/pipeline/lanes/train-image-smoke-paths.ts";
import { TEST_IMAGES } from "#test-identity";
import {
  ConfigResponseSchema,
  createSignedConfigRequest,
  createTestSigningKeyPair,
  TEST_CATALOG_JSON,
} from "#test-signed-request";
import {
  BASE_SHA,
  MERGE_BOT,
  PR1_SHA,
  PR2_SHA,
  RELEASE_ONLY_SECRETS,
  TRAIN_SHA,
  workflowData,
} from "./merge-train-fixtures.ts";

const { publicKey, privateKey } = createTestSigningKeyPair();

const FORBIDDEN_TRAIN_SECRETS = [
  ...RELEASE_ONLY_SECRETS.filter((s) => s !== "DOCKERHUB_READ_CONFIG_JSON"),
  "DELIVERY_API_TOKEN",
];

type MockPull = {
  readonly number: number;
  readonly headSha: string;
  readonly author?: string;
};

function trainMessage(members: readonly MockPull[]): string {
  const trailers = [
    "Merge-Train: MT-214",
    "Train-Attempt: 1",
    `Base-Sha: ${BASE_SHA}`,
    ...members.map((m) => `Member-PR: #${String(m.number)}@${m.headSha}`),
  ];
  return `merge-train(MT-214): verify ${String(members.length)} PR(s) onto ${BASE_SHA.slice(0, 10)}\n\n${trailers.join("\n")}`;
}

function createGitHubMock(options: {
  readonly changedFiles: readonly string[];
  readonly pulls?: readonly MockPull[];
}) {
  const pulls = options.pulls ?? [
    { number: 6201, headSha: PR1_SHA, author: "shepherdjerred" },
    { number: 6202, headSha: PR2_SHA, author: "derrej" },
  ];
  const byNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  const message = trainMessage(pulls);

  return (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = url.pathname.replace(
      /^\/repos\/shepherdjerred\/monorepo/u,
      "",
    );
    if (path === `/git/commits/${TRAIN_SHA}`) {
      return Promise.resolve(
        Response.json({
          sha: TRAIN_SHA,
          message,
          parents: [{ sha: BASE_SHA }],
        }),
      );
    }
    const reviewMatch = /^\/pulls\/(\d+)\/reviews$/u.exec(path);
    if (reviewMatch?.[1] !== undefined) {
      return Promise.resolve(Response.json([]));
    }
    const pullMatch = /^\/pulls\/(\d+)$/u.exec(path);
    if (pullMatch?.[1] !== undefined) {
      const pull = byNumber.get(Number(pullMatch[1]));
      if (pull === undefined) {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      return Promise.resolve(
        Response.json({
          number: pull.number,
          state: "open",
          merged: false,
          merged_at: null,
          user: { login: pull.author ?? "shepherdjerred" },
          head: {
            ref: `feat/pr-${String(pull.number)}`,
            sha: pull.headSha,
            repo: { id: 1, full_name: "shepherdjerred/monorepo" },
          },
          base: {
            ref: "main",
            sha: BASE_SHA,
            repo: { id: 1, full_name: "shepherdjerred/monorepo" },
          },
        }),
      );
    }
    if (path === `/compare/${BASE_SHA}...${TRAIN_SHA}`) {
      return Promise.resolve(
        Response.json({
          status: "ahead",
          merge_base_commit: { sha: BASE_SHA },
          files: options.changedFiles.map((filename) => ({ filename })),
        }),
      );
    }
    return Promise.resolve(new Response(`unexpected ${path}`, { status: 404 }));
  };
}

function createGateApp(options: {
  readonly changedFiles: readonly string[];
  readonly pulls?: readonly MockPull[];
  readonly browserGate?: boolean;
  readonly imageSmoke?: boolean;
  readonly sourceCache?: boolean;
}) {
  const github = createGitHubMock({
    changedFiles: options.changedFiles,
    ...(options.pulls === undefined ? {} : { pulls: options.pulls }),
  });
  const browserGateSpy = vi.fn(() =>
    Promise.resolve(options.browserGate ?? true),
  );
  const imageSmokeSpy = vi.fn(() =>
    Promise.resolve(options.imageSmoke ?? true),
  );
  const app = createApp({
    publicKey: () => Promise.resolve(publicKey),
    trustedGateImage: TEST_IMAGES.base,
    imageFetcher: (file) =>
      Promise.resolve(
        file.endsWith("catalog.json")
          ? TEST_CATALOG_JSON
          : `sha256:${"a".repeat(64)}`,
      ),
    compareChangedFiles: () => Promise.resolve([...options.changedFiles]),
    changedBase: () => Promise.resolve(BASE_SHA),
    verifyBase: () => Promise.resolve(BASE_SHA),
    imageReleaseBase: () => Promise.resolve(undefined),
    sourceCacheEnabled: () => Promise.resolve(options.sourceCache === true),
    mergeTrainBrowserGateEnabled: browserGateSpy,
    mergeTrainImageSmokeEnabled: imageSmokeSpy,
    mergeTrainSelection: (pipeline) =>
      mergeTrainSelection(pipeline, "gh-token", github),
  });
  return { app, browserGateSpy, imageSmokeSpy };
}

async function trainConfigs(options: Parameters<typeof createGateApp>[0]) {
  const { app } = createGateApp(options);
  const request = await createSignedConfigRequest(privateKey, {
    event: "push",
    branch: "merge-train/MT-214-a1",
    ref: "refs/heads/merge-train/MT-214-a1",
    refspec: "",
    commit: TRAIN_SHA,
    author: MERGE_BOT,
    sender: MERGE_BOT,
    from_fork: false,
    pr_draft: false,
    forge_url: `https://github.com/shepherdjerred/monorepo/commit/${TRAIN_SHA}`,
    changed_files: [],
  });
  const response = await app.request(request);
  expect(response.status).toBe(200);
  return ConfigResponseSchema.parse(await response.json()).configs;
}

function selectedBrowsers(
  configs: readonly { readonly name: string; readonly data: string }[],
): string[] {
  return BROWSER_WORKFLOWS.filter(
    (key) => workflowData(configs, key) !== undefined,
  );
}

describe("EXP-214 pre-merge partition-targeted Playwright gates on merge-train/*", () => {
  test.each([
    {
      label: "media package",
      files: ["packages/media/src/index.ts"],
      expected: ["playwright-media-e2e"],
    },
    {
      label: "tasknotes-web",
      files: ["packages/tasknotes-web/src/App.tsx"],
      expected: ["playwright-media-e2e"],
    },
    {
      label: "tasknotes-server",
      files: ["packages/tasknotes-server/src/index.ts"],
      expected: ["playwright-media-e2e"],
    },
    {
      label: "tracker (apps partition)",
      files: ["packages/tracker/src/index.ts"],
      expected: ["playwright-apps-e2e"],
    },
    {
      label: "artifacts (apps partition)",
      files: ["packages/artifacts/src/index.ts"],
      expected: ["playwright-apps-e2e"],
    },
    {
      label: "console-audit synthetic console (feeds)",
      files: ["packages/feeds/src/client/App.tsx"],
      expected: ["playwright-apps-e2e"],
    },
    {
      label: "delivery (media + console-audit apps)",
      files: ["packages/delivery/src/client/App.tsx"],
      expected: ["playwright-apps-e2e", "playwright-media-e2e"],
    },
    {
      label: "sjer.red (primary only)",
      files: ["packages/sjer.red/src/pages/index.astro"],
      expected: ["playwright-e2e"],
    },
    {
      label: "docs wiki (primary only)",
      files: ["packages/docs/wiki/src/content/docs/index.md"],
      expected: ["playwright-e2e"],
    },
    {
      label: "orange (primary only)",
      files: ["packages/orange/src/index.ts"],
      expected: ["playwright-e2e"],
    },
    {
      label: "temporal + storm changelogs (primary only)",
      files: ["packages/the-storm/tools/changelogs/build.ts"],
      expected: ["playwright-e2e"],
    },
    {
      label: "shared console-ui (all three partitions)",
      files: ["packages/console-ui/src/button.tsx"],
      expected: [
        "playwright-e2e",
        "playwright-apps-e2e",
        "playwright-media-e2e",
      ],
    },
    {
      label: "shared frontend loaded React component (all three partitions)",
      files: ["packages/loaded/src/react.tsx"],
      expected: [
        "playwright-e2e",
        "playwright-apps-e2e",
        "playwright-media-e2e",
      ],
    },
    {
      label: "shared Playwright e2e port helper (all three partitions)",
      files: ["scripts/lib/e2e/e2e-port.ts"],
      expected: [
        "playwright-e2e",
        "playwright-apps-e2e",
        "playwright-media-e2e",
      ],
    },
    {
      label: "Hub frontend dependency incidents (primary + apps)",
      files: ["packages/incidents/src/client/App.tsx"],
      expected: ["playwright-e2e", "playwright-apps-e2e"],
    },
    {
      label: "sjer.red frontend dependency webring (primary only)",
      files: ["packages/webring/src/index.ts"],
      expected: ["playwright-e2e"],
    },
    {
      label: "shared frontend dependency text (primary + apps)",
      files: ["packages/text/src/index.ts"],
      expected: ["playwright-e2e", "playwright-apps-e2e"],
    },
    {
      label: "homelab cdk8s-only train (zero browser pods)",
      files: [
        "packages/homelab/src/cdk8s/src/resources/argo-applications/app.ts",
      ],
      expected: [],
    },
    {
      label: "homelab tofu-only train (zero browser pods)",
      files: ["packages/homelab/src/tofu/seaweedfs/main.tf.json"],
      expected: [],
    },
    {
      label: "backend toolkit-only train (zero browser pods)",
      files: ["packages/toolkit/src/handlers/pr.ts"],
      expected: [],
    },
    {
      label: "root lockfile/manifest/turbo change (zero browser pods)",
      files: ["bun.lock", "package.json", "turbo.json"],
      expected: [],
    },
  ])("selects exact partitions for $label", async ({ files, expected }) => {
    const configs = await trainConfigs({
      changedFiles: files,
      browserGate: true,
      imageSmoke: false,
    });
    expect(selectedBrowsers(configs)).toEqual(expected);

    const complete = workflowData(configs, "ci-complete");
    for (const key of expected) {
      const yaml = workflowData(configs, key);
      expect(yaml, key).toBeDefined();
      expect(yaml, key).not.toContain("ci-artifact.ts put");
      expect(yaml, key).toContain(`export CI_CHANGED_BASE=${BASE_SHA}`);
      expect(complete, key).toContain(`ci/woodpecker/push/${key}`);
    }
    if (expected.includes("playwright-e2e")) {
      expect(workflowData(configs, "playwright-e2e")).toContain(
        "--partition primary",
      );
    }
  });

  test("kill switch off falls back to ci/ci-playwright/** only and still suppresses artifact publishing on train", async () => {
    const uiConfigs = await trainConfigs({
      changedFiles: [
        "packages/sjer.red/src/pages/index.astro",
        "packages/media/src/index.ts",
        "packages/tracker/src/index.ts",
      ],
      browserGate: false,
      imageSmoke: false,
    });
    expect(selectedBrowsers(uiConfigs)).toEqual([]);

    const imagePromo = await trainConfigs({
      changedFiles: ["ci/ci-playwright/DIGEST"],
      browserGate: false,
      imageSmoke: false,
    });
    expect(selectedBrowsers(imagePromo)).toEqual([
      "playwright-e2e",
      "playwright-apps-e2e",
      "playwright-media-e2e",
    ]);
    expect(workflowData(imagePromo, "playwright-e2e")).not.toContain(
      "ci-artifact.ts put",
    );
  });
});

const SMOKE_SELECTION_CASES: readonly (readonly [
  string,
  readonly string[],
  boolean,
])[] = [
  ["image-owning app (tracker)", ["packages/tracker/src/index.ts"], true],
  [
    "embedded toolkit CLI (temporal-worker)",
    ["packages/toolkit/src/index.ts"],
    true,
  ],
  ["Dockerfile edit", ["packages/media/Dockerfile"], true],
  ["docker-bake.json", ["docker-bake.json"], true],
  ["ci/scripts/images/**", ["ci/scripts/images/bake-images.ts"], true],
  ["scripts/lib/run.ts (temporal-worker image)", ["scripts/lib/run.ts"], true],
  [
    "scripts/lib/s3-static-site.ts (temporal-worker image)",
    ["scripts/lib/s3-static-site.ts"],
    true,
  ],
  [
    "scripts/lib/merge/producer.ts (temporal-worker image)",
    ["scripts/lib/merge/producer.ts"],
    true,
  ],
  [
    "scripts/package.json (temporal-worker install)",
    ["scripts/package.json"],
    true,
  ],
  [
    "packages/discord-plays-web (arcade image)",
    ["packages/discord-plays-web/src/index.ts"],
    true,
  ],
  ["bun.lock", ["bun.lock"], true],
  [
    "homelab image source",
    ["packages/homelab/images/caddy-s3proxy/Dockerfile"],
    true,
  ],
  ["docs wiki only", ["packages/docs/wiki/src/content/docs/index.md"], false],
  [
    "sjer.red static site only",
    ["packages/sjer.red/src/pages/index.astro"],
    false,
  ],
  [
    "homelab cdk8s manifest only",
    ["packages/homelab/src/cdk8s/src/resources/argo-applications/app.ts"],
    false,
  ],
  [
    "homelab tofu only",
    ["packages/homelab/src/tofu/seaweedfs/main.tf.json"],
    false,
  ],
  ["homelab misc non-image source", ["packages/homelab/src/example.ts"], false],
  ["dotfiles only", ["packages/dotfiles/dot_zshrc"], false],
];

describe("EXP-214 pre-merge affected Docker/AOT image smoke gate on merge-train/*", () => {
  test.each(SMOKE_SELECTION_CASES)(
    "selects train-image-smoke=%s for %s",
    async (_label, files, shouldSelect) => {
      const configs = await trainConfigs({
        changedFiles: files,
        browserGate: false,
        imageSmoke: true,
        sourceCache: true,
      });
      const smoke = workflowData(configs, "train-image-smoke");
      if (!shouldSelect) {
        expect(smoke).toBeUndefined();
        expect(workflowData(configs, "ci-complete")).not.toContain(
          "train-image-smoke",
        );
        return;
      }
      expect(smoke).toBeDefined();
      expect(smoke).toContain("bake-images.ts --affected");
      expect(smoke).not.toContain("bake-images.ts --push");
      expect(smoke).toContain("dockerhub-env.ts --reader");
      const smokeVar = "CADDYFILE_SMOKE_PATH";
      const smokePath = "/tmp/caddyfile.generated";
      expect(smoke).toContain(`generate-caddyfile.ts ${smokePath}`);
      expect(smoke).toContain(`${smokeVar}=${smokePath}`);
      expect(smoke).toContain(`export CI_CHANGED_BASE=${BASE_SHA}`);
      expect(smoke).toContain("PUSH_CACHE: 'false'");
      expect(smoke).toContain("CI_RELEASE_NUMBER: '0'");
      expect(smoke).toContain("DOCKERHUB_READ_CONFIG_JSON");
      expect(smoke).toContain("CI_SOURCE_COMPACT: train");
      expect(parse(smoke ?? "")).toMatchObject({
        concurrency: { limit: 1, group: "train-image-smoke" },
        labels: {
          backend: "kubernetes",
          "ci-pool": "main",
          "kueue.x-k8s.io/priority-class": "ci-main",
        },
        steps: [
          {
            backend_options: {
              kubernetes: {
                resources: {
                  requests: { cpu: "500m", memory: "512Mi" },
                },
              },
            },
          },
        ],
      });
      expect(workflowData(configs, "ci-complete")).toContain(
        "ci/woodpecker/push/train-image-smoke",
      );
      const allYaml = configs.map((entry) => entry.data).join("\n");
      for (const secret of FORBIDDEN_TRAIN_SECRETS) {
        expect(allYaml, secret).not.toContain(secret);
      }
    },
  );

  test("kill switch off and credentialless trains never emit train-image-smoke", async () => {
    const disabled = await trainConfigs({
      changedFiles: ["packages/tracker/src/index.ts", "docker-bake.json"],
      browserGate: false,
      imageSmoke: false,
    });
    expect(workflowData(disabled, "train-image-smoke")).toBeUndefined();

    const credentialless = await trainConfigs({
      changedFiles: ["packages/tracker/src/index.ts", "docker-bake.json"],
      pulls: [
        { number: 6201, headSha: PR1_SHA, author: "renovate[bot]" },
        { number: 6202, headSha: PR2_SHA, author: "shepherdjerred" },
      ],
      browserGate: true,
      imageSmoke: true,
    });
    expect(workflowData(credentialless, "train-image-smoke")).toBeUndefined();
    expect(selectedBrowsers(credentialless)).toEqual([]);
    expect(
      credentialless.every((entry) => !entry.data.includes("secrets:")),
    ).toBe(true);
  });

  test("ordinary PRs and main pushes stay isolated from merge-train pre-merge gates", async () => {
    const { app, browserGateSpy, imageSmokeSpy } = createGateApp({
      changedFiles: [
        "packages/sjer.red/src/pages/index.astro",
        "packages/tracker/src/index.ts",
      ],
      browserGate: true,
      imageSmoke: true,
    });

    const prReq = await createSignedConfigRequest(privateKey, {
      event: "pull_request",
      branch: "main",
      ref: "refs/pull/6201/head",
      refspec: "feat/pr-6201:main",
      commit: PR1_SHA,
      author: "shepherdjerred",
      sender: "shepherdjerred",
      from_fork: false,
      pr_draft: false,
      changed_files: [
        "packages/sjer.red/src/pages/index.astro",
        "packages/tracker/src/index.ts",
      ],
    });
    const prRes = await app.request(prReq);
    expect(prRes.status).toBe(200);
    const prConfigs = ConfigResponseSchema.parse(await prRes.json()).configs;
    expect(selectedBrowsers(prConfigs)).toEqual([]);
    expect(workflowData(prConfigs, "train-image-smoke")).toBeUndefined();
    expect(browserGateSpy).not.toHaveBeenCalled();
    expect(imageSmokeSpy).not.toHaveBeenCalled();

    const mainReq = await createSignedConfigRequest(privateKey, {
      event: "push",
      branch: "main",
      ref: "refs/heads/main",
      refspec: "",
      commit: TRAIN_SHA,
      author: "shepherdjerred",
      sender: "shepherdjerred",
      from_fork: false,
      pr_draft: false,
      changed_files: ["packages/sjer.red/src/pages/index.astro"],
    });
    const mainRes = await app.request(mainReq);
    expect(mainRes.status).toBe(200);
    const mainConfigs = ConfigResponseSchema.parse(
      await mainRes.json(),
    ).configs;
    expect(workflowData(mainConfigs, "train-image-smoke")).toBeUndefined();
    expect(workflowData(mainConfigs, "playwright-e2e")).toContain(
      "ci-artifact.ts put sjer-red-dist",
    );
    expect(workflowData(mainConfigs, "playwright-e2e")).toContain(
      "ci-artifact.ts put wiki-dist",
    );
  });

  test("covers every registered application image owner in TRAIN_IMAGE_SMOKE_INCLUDE", () => {
    const globs = TRAIN_IMAGE_SMOKE_INCLUDE.map((p) => new Bun.Glob(p));
    for (const target of Object.keys(IMAGE_TARGET_REGISTRY)) {
      const samplePath =
        target === "temporal-worker"
          ? "packages/temporal/src/index.ts"
          : target === "scout-for-lol"
            ? "packages/scout-for-lol/packages/backend/src/index.ts"
            : `packages/${target}/src/index.ts`;
      expect(
        globs.some((g) => g.match(samplePath)),
        `${target} (${samplePath}) must match TRAIN_IMAGE_SMOKE_INCLUDE`,
      ).toBe(true);
    }
  });
});
