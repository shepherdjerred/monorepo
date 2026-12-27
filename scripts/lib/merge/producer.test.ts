import { test, expect, vi } from "vitest";
import {
  MergeProducerSchema,
  MergeSubmissionSchema,
  type MergeProducer,
  mergeProducerTokenName,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MERGE_SUBMIT_ORIGIN,
  MergeReleaseSchema,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { producerMember } from "@shepherdjerred/ops-model/merge-producer.ts";
import { submitProducer } from "./producer.ts";

const login = "publisher[bot]";
const repo = { full_name: "shepherdjerred/monorepo" };
const headSha = "e".repeat(40);
const member = { pr: 19, headSha };
const producer = "ci-image-pin";
const input = {
  producer,
  pr: "19",
  githubToken: "ghs_example",
  headSha,
} as const;
const branches: Record<MergeProducer, string> = {
  "ci-image-pin": "chore/ci-base-pin-pending",
  "cooklang-release": "chore/cooklang-version-bump-pending",
  "data-dragon": "chore/scout-data-dragon-16.2.1",
  "scout-lane-priors": "chore/scout-lane-priors-acde12345678",
  "scout-champion-meta": "chore/scout-champion-meta-12345678abcd",
  "scout-tips": "chore/scout-tips-16.2.1",
  "scout-queue-windows": "chore/scout-queue-windows",
  "link-rot": "chore/link-rot-1234abcd",
  "glitter-context":
    "chore/glitter-context-refresh-00000000-0000-4000-8000-000000000123",
};
const pull = {
  number: 19,
  user: { login, type: "Bot" },
  head: { repo, ref: branches[producer], sha: headSha },
  base: { repo, ref: "main" },
  draft: false,
  merged: false,
  state: "open",
  auto_merge: null,
  stack: null,
};
const ids = MergeProducerSchema.options;
const release = MergeReleaseSchema.parse({
  stage: "active",
  appId: 1234,
  authItem: "a".repeat(26),
  providerItem: "b".repeat(26),
  appLogin: "merge[bot]",
  producerLogins: Object.fromEntries(ids.map((id) => [id, login])),
  producerItems: Object.fromEntries(
    ids.map((id, i) => [id, String.fromCodePoint(99 + i).repeat(26)]),
  ),
});
const env = { [mergeProducerTokenName(producer)]: "x".repeat(32) };
const now = new Date().toISOString();
const receipt = {
  id: "MB-5",
  attempt: 1,
  mode: "single",
  members: [member],
  producer,
  revision: 1,
  state: "queued",
  createdAt: now,
  updatedAt: now,
  commits: [],
  prepared: null,
  githubRequestId: null,
  needsAction: false,
  terminal: false,
  queuePosition: 1,
  reason: null,
};

test("a producer can authorize exactly its own same-repo bot branch family", () => {
  for (const scope of ids) {
    const target = { ...pull, head: { ...pull.head, ref: branches[scope] } };
    for (const caller of ids) {
      expect(producerMember(caller, login, target)).toEqual(
        scope === caller ? member : null,
      );
    }
  }
  expect(producerMember(producer, "another[bot]", pull)).toBeNull();
  for (const invalid of [
    { user: { login, type: "User" } },
    { draft: true },
    { auto_merge: {} },
    { stack: { number: 8 } },
    { base: { repo, ref: "topic" } },
    { head: { ...pull.head, repo: { full_name: "other/monorepo" } } },
  ])
    expect(producerMember(producer, login, { ...pull, ...invalid })).toBeNull();
});

test("active cutover submits one frozen PR, deterministic across retries with isolated credentials", async () => {
  const request = vi.fn((url: string, _init: RequestInit) =>
    Promise.resolve(
      Response.json(url.startsWith(MERGE_SUBMIT_ORIGIN) ? receipt : pull),
    ),
  );
  for (const pr of [
    "19",
    "https://github.com/shepherdjerred/monorepo/pull/19",
  ]) {
    expect(
      await submitProducer({ ...input, pr }, { release, env, request }),
    ).toBe(true);
  }
  const posts = request.mock.calls.filter(([, init]) => init.method === "POST");
  expect(posts).toHaveLength(2);
  const [url, init] = posts[0] ?? [];
  expect(url).toBe(MERGE_SUBMIT_ORIGIN + "/api/merge/internal/v1/submit");
  expect(init?.body).toBe(posts.at(-1)?.[1].body);
  if (typeof init?.body !== "string") throw new TypeError("Missing body");
  expect(MergeSubmissionSchema.parse(JSON.parse(init.body))).toMatchObject({
    mode: "single",
    members: [member],
  });
  expect(new Headers(init.headers).get("Authorization")).toBe(
    "Bearer " + "x".repeat(32),
  );
  expect(
    new Headers(request.mock.calls[0]?.[1].headers).get("Authorization"),
  ).toBe("Bearer " + input.githubToken);
});

test("only pre-cutover returns control to the direct path", async () => {
  const request = vi.fn(() => Promise.resolve(Response.json(pull)));
  expect(
    await submitProducer(input, {
      release: { stage: "prepared" },
      env: {},
      request,
    }),
  ).toBe(false);
  await expect(
    submitProducer(input, { release, env: {}, request }),
  ).rejects.toThrow("credential");
  expect(request).not.toHaveBeenCalled();
  await expect(
    submitProducer(
      { ...input, headSha: "f".repeat(40) },
      { release, env, request, sleep: () => Promise.resolve() },
    ),
  ).rejects.toThrow("Unexpected bot");
  request
    .mockResolvedValueOnce(Response.json(pull))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(
    submitProducer(input, { release, env, request }),
  ).rejects.toThrow("503");
  request
    .mockResolvedValueOnce(Response.json(pull))
    .mockResolvedValueOnce(Response.json({ ...receipt, producer: "link-rot" }));
  await expect(
    submitProducer(input, { release, env, request }),
  ).rejects.toThrow("Unverified");
});

test("retries reading producer PR when GitHub head.sha lags behind a fresh push", async () => {
  const stalePull = { ...pull, head: { ...pull.head, sha: "0".repeat(40) } };
  const sleep = vi.fn(() => Promise.resolve());
  const request = vi
    .fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(stalePull))
    .mockResolvedValueOnce(Response.json(stalePull))
    .mockResolvedValueOnce(Response.json(pull))
    .mockResolvedValueOnce(Response.json(receipt));
  expect(await submitProducer(input, { release, env, request, sleep })).toBe(
    true,
  );
  expect(sleep).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledTimes(4);
});
