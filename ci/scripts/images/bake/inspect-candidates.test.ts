import { expect, test } from "vitest";
import { TransientError } from "../../../../scripts/lib/transient-error.ts";
import { pushImages } from "../bake-images.ts";

function inspectThree(
  events: string[],
  read: (name: string) => Promise<void>,
  smoke: (name: string) => Promise<void>,
) {
  return pushImages(
    {
      targets: ["streambot", "scout-for-lol", "starlight-karma-bot"],
      commit: "commit",
      buildNumber: "42",
      contractHash: "contract",
    },
    {
      environment: {},
      executor: async (command) => {
        events.push(command.includes("--push") ? "push" : "tag");
        return { exitCode: 0, stdout: "", stderr: "" };
      },
      readRetainableImages: async () => new Map(),
      verifyPrivateRepositories: async () => {
        events.push("private");
      },
      getManifestDigest: async () => {
        events.push("manifest");
        return `sha256:${"b".repeat(64)}`;
      },
      verifyRegistryAccess: read,
      getApplicationFingerprint: async () => "new",
      getRuntimeFingerprint: async () => "new",
      smokeCandidate: async (name) => {
        events.push(`smoke:${name}`);
        await smoke(name);
      },
      writeDeliveryMetadata: async (digests) => {
        events.push(...Object.keys(digests));
      },
      writeText: async () => {
        events.push("outcomes");
      },
    },
  );
}

const digest = `sha256:${"c".repeat(64)}`;
const image = "docker.io/shepherdjerred/streambot";
const candidate = `${image}@${digest}`;
const source = "org.opencontainers.image.source";
const labels = { [source]: "https://github.com/shepherdjerred/monorepo" };
const metadata = {
  architecture: "amd64",
  os: "linux",
  rootfs: { type: "layers", diff_ids: [] },
  config: { Labels: labels },
};
const throughRead = [
  "push",
  `${image}:candidate-commit-42`,
  ["access", "streambot", digest],
  [
    "docker",
    "buildx",
    "imagetools",
    "inspect",
    candidate,
    "--format",
    "{{json .Image}}",
  ],
];

function pushApplication(events: unknown[], response: unknown) {
  return pushImages(
    {
      targets: ["streambot"],
      commit: "commit",
      buildNumber: "42",
      contractHash: "contract",
    },
    {
      environment: {},
      executor: async (command) => {
        const push = command.includes("--push");
        events.push(push ? "push" : command);
        return {
          exitCode: 0,
          stdout: push ? "" : JSON.stringify(response),
          stderr: "",
        };
      },
      readRetainableImages: async () => new Map(),
      verifyPrivateRepositories: () => Promise.resolve(),
      getManifestDigest: async (tag) => {
        events.push(tag);
        return digest;
      },
      verifyRegistryAccess: async (name, reference) => {
        events.push(["access", name, reference]);
      },
      smokeCandidate: async (name, reference) => {
        events.push(["smoke", name, reference]);
      },
      writeDeliveryMetadata: async (digests) => {
        events.push(digests);
      },
      writeText: async () => {
        events.push("outcomes");
      },
    },
  );
}

test("uses one exact-digest read for source and runtime before smoke and receipt", async () => {
  const events: unknown[] = [];
  await pushApplication(events, metadata);
  expect(events).toEqual([
    ...throughRead,
    ["smoke", "streambot", candidate],
    { "shepherdjerred/streambot": digest },
    "outcomes",
  ]);
});

test.each([
  {
    reason: "wrong source",
    response: {
      ...metadata,
      config: { Labels: { [source]: "another-source" } },
    },
    error: "must carry org.opencontainers.image.source",
  },
  {
    reason: "only a top-level label",
    response: { ...metadata, config: {}, Labels: labels },
    error: /source|labels/iu,
  },
  {
    reason: "missing source",
    response: { ...metadata, config: { Labels: {} } },
    error: /source/iu,
  },
  {
    reason: "invalid runtime",
    response: { ...metadata, rootfs: null },
    error: /rootfs/u,
  },
])("blocks smoke and receipt with $reason", async ({ response, error }) => {
  const events: unknown[] = [];
  await expect(pushApplication(events, response)).rejects.toThrow(error);
  expect(events).toEqual(throughRead);
});

test("bounds inspection and exact smoke together, then publishes in target order", async () => {
  const events: string[] = [];
  const releaseFirst = Promise.withResolvers<undefined>();
  const secondStarted = Promise.withResolvers<undefined>();
  const firstSmoking = Promise.withResolvers<undefined>();
  const secondSmoking = Promise.withResolvers<undefined>();
  const finishSecond = Promise.withResolvers<undefined>();
  const finishFirst = Promise.withResolvers<undefined>();
  const thirdSmoking = Promise.withResolvers<undefined>();
  const result = inspectThree(
    events,
    async (name) => {
      if (name === "streambot") await releaseFirst.promise;
      if (name === "scout-for-lol") secondStarted.resolve(undefined);
    },
    async (name) => {
      if (name === "streambot") {
        firstSmoking.resolve(undefined);
        await finishFirst.promise;
      } else if (name === "scout-for-lol") {
        secondSmoking.resolve(undefined);
        await finishSecond.promise;
      } else {
        thirdSmoking.resolve(undefined);
      }
    },
  );
  await secondStarted.promise;
  expect(events).toEqual(["private", "push", "manifest", "manifest"]);
  await secondSmoking.promise;
  releaseFirst.resolve(undefined);
  await firstSmoking.promise;
  const firstPair = [
    "private",
    "push",
    "manifest",
    "manifest",
    "smoke:scout-for-lol",
    "smoke:streambot",
  ];
  expect(events).toEqual(firstPair);
  finishSecond.resolve(undefined);
  await thirdSmoking.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  const checked = [...firstPair, "manifest", "smoke:starlight-karma-bot"];
  expect(events).toEqual(checked);
  finishFirst.resolve(undefined);
  await result;
  expect(events).toEqual([
    ...checked,
    "tag",
    "shepherdjerred/streambot",
    "shepherdjerred/scout-for-lol",
    "shepherdjerred/starlight-karma-bot",
    "outcomes",
  ]);
});

test("an earlier smoke failure wins even if the second smoke fails first", async () => {
  const events: string[] = [];
  const releaseFirst = Promise.withResolvers<undefined>();
  const first = new Error("first smoke");
  const result = inspectThree(
    events,
    () => Promise.resolve(),
    async (name) => {
      if (name === "streambot") {
        await releaseFirst.promise;
        throw first;
      }
      releaseFirst.resolve(undefined);
      throw new TransientError("second smoke");
    },
  );
  await expect(result).rejects.toBe(first);
  expect(events).toEqual([
    "private",
    "push",
    "manifest",
    "manifest",
    "smoke:streambot",
    "smoke:scout-for-lol",
  ]);
});

test("a later transient read error stops prefetch and is reported in target order", async () => {
  const events: string[] = [];
  const second = Promise.withResolvers<undefined>();
  const failure = new TransientError("registry unavailable");
  const result = inspectThree(
    events,
    async (name) => {
      if (name === "streambot") await second.promise;
      if (name === "scout-for-lol") {
        second.resolve(undefined);
        throw failure;
      }
    },
    () => Promise.resolve(),
  );
  await expect(result).rejects.toBe(failure);
  expect(events).toEqual([
    "private",
    "push",
    "manifest",
    "manifest",
    "smoke:streambot",
  ]);
});

test.each(["inspection", "smoke"])(
  "drains a failing lookahead after a first %s error",
  async (stage) => {
    const events: string[] = [];
    const failed = Promise.withResolvers<undefined>();
    const releaseSecond = Promise.withResolvers<undefined>();
    const first = new Error("first failure");
    const fail = () => {
      failed.resolve(undefined);
      throw first;
    };
    async function exercise() {
      try {
        await inspectThree(
          events,
          async (name) => {
            if (name === "streambot" && stage === "inspection") fail();
            if (name === "scout-for-lol") {
              await releaseSecond.promise;
              events.push("second failed");
              throw new TransientError("later failure");
            }
          },
          async () => fail(),
        );
      } finally {
        events.push("settled");
      }
    }
    const result = expect(exercise()).rejects.toBe(first);
    await failed.promise;
    // Allow the first rejection to propagate with the next read still blocked.
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseSecond.resolve(undefined);
    await result;
    expect(events).toEqual([
      "private",
      "push",
      "manifest",
      "manifest",
      ...(stage === "smoke" ? ["smoke:streambot"] : []),
      "second failed",
      "settled",
    ]);
  },
);

test("does not boot the second candidate if the first failed during its read", async () => {
  const events: string[] = [];
  const release = Promise.withResolvers<undefined>();
  const failed = Promise.withResolvers<undefined>();
  const first = new Error("first smoke");
  const result = inspectThree(
    events,
    async (name) => {
      if (name === "scout-for-lol") await release.promise;
    },
    async () => {
      failed.resolve(undefined);
      throw first;
    },
  );
  const rejected = expect(result).rejects.toBe(first);
  await failed.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  release.resolve(undefined);
  await rejected;
  expect(events).toEqual([
    "private",
    "push",
    "manifest",
    "manifest",
    "smoke:streambot",
  ]);
});
