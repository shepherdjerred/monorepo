import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  approvedImageRefreshRunner,
  imageRefreshRegistryMode,
} from "./image-refresh-config.ts";

test("catalog mode requires a fresh main/prod flag answer", async () => {
  const resolveBooleanEvaluation = vi.fn(async () => ({ value: false }));
  const provider = {
    initialize: vi.fn(() => Promise.resolve()),
    resolveBooleanEvaluation,
    onClose: vi.fn(() => Promise.resolve()),
  };
  const factory = vi.fn(() => provider);
  expect(await imageRefreshRegistryMode("https://flags.example", factory)).toBe(
    "v1",
  );
  expect(factory).toHaveBeenCalledWith("https://flags.example");
  expect(resolveBooleanEvaluation).toHaveBeenCalledWith(
    "woodpecker-delivery-catalog-v2-enabled",
    false,
    { targetingKey: "main", stage: "prod" },
  );
  expect(provider.onClose).toHaveBeenCalled();
  await expect(
    imageRefreshRegistryMode("https://flags.example", () => ({
      ...provider,
      initialize: async () => {
        throw new Error("unavailable");
      },
    })),
  ).rejects.toThrow("unavailable");
});

test("reads Woodpecker's deployment document independently of Delivery's", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      deployment: "woodpecker/prod",
      revision: 1,
      flags: [
        {
          type: "boolean",
          key: "woodpecker-delivery-catalog-v2-enabled",
          default: true,
          rollouts: [],
        },
      ],
    }),
  );
  try {
    expect(await imageRefreshRegistryMode("http://flags.invalid:8080")).toBe(
      "v2",
    );
    expect(fetcher.mock.calls[0]?.[0]).toEqual(
      expect.stringContaining("/v1/deployments/woodpecker/prod/snapshot"),
    );
  } finally {
    fetcher.mockRestore();
  }
});

test("runner trust file is absent by default and rejects unpinned values", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "image-refresh-config-"));
  const runnerPath = path.join(directory, "runner-image");
  try {
    expect(await approvedImageRefreshRunner(runnerPath)).toBeUndefined();
    await writeFile(runnerPath, "docker.io/shepherdjerred/ci-base:latest");
    await expect(approvedImageRefreshRunner(runnerPath)).rejects.toThrow(
      "invalid",
    );
    const image = `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`;
    await writeFile(runnerPath, image);
    expect(await approvedImageRefreshRunner(runnerPath)).toBe(image);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
