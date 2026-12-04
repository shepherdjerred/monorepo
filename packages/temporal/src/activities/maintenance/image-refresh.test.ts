import { beforeEach, describe, expect, test, vi } from "vitest";
import type * as MaintenanceClient from "./ci-maintenance-client.ts";
import { ImageRefreshReadiness } from "#activities/delivery/image-refresh/client.ts";

const mocks = vi.hoisted(() => ({
  getBranch: vi.fn(),
  recent: vi.fn(),
  details: vi.fn(),
}));
vi.mock("./ci-maintenance-client.ts", async (importOriginal) => {
  const original = await importOriginal<typeof MaintenanceClient>();
  return {
    ...original,
    maintenanceGithub: () =>
      Promise.resolve({ rest: { repos: { getBranch: mocks.getBranch } } }),
    recentMaintenancePipelines: mocks.recent,
    maintenancePipeline: mocks.details,
    required: (key: string) =>
      ({ WOODPECKER_URL: "https://ci.example", WOODPECKER_REPO_ID: "1" })[key],
  };
});
import { imageRefreshCiActivities as activities } from "./image-refresh.ts";

const sha = "a".repeat(40);
const row = {
  number: 9,
  commit: sha,
  status: "success",
  event: "push",
  branch: "main",
  ref: "refs/heads/main",
  message: "commit",
  workflows: ["verify", "images", "helm-push", "delivery-publish"].map(
    (name) => ({ name, state: "success" }),
  ),
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getBranch.mockResolvedValue({ data: { commit: { sha } } });
  mocks.recent.mockImplementation((event: string) =>
    Promise.resolve(event === "push" ? [row] : []),
  );
  mocks.details.mockResolvedValue(row);
});

describe("image refresh admission", () => {
  test("defaults old readiness responses to strict head until Delivery opts in", () => {
    expect(ImageRefreshReadiness.parse({ ready: true }).sourcePolicy).toBe(
      "head",
    );
    expect(
      ImageRefreshReadiness.parse({
        ready: true,
        sourcePolicy: "verified-ancestor",
      }).sourcePolicy,
    ).toBe("verified-ancestor");
  });
  test("selects only the complete push at current main", async () => {
    expect(await activities.selectImageRefreshSource("head")).toEqual({
      sourceRevision: sha,
      sourceCiUrl: "https://ci.example/repos/1/pipeline/9",
    });
    mocks.getBranch.mockResolvedValue({
      data: { commit: { sha: "b".repeat(40) } },
    });
    expect(await activities.selectImageRefreshSource("head")).toBeNull();
  });
  test("ancestor policy chooses the newest complete verified push during main churn", async () => {
    const newer = { ...row, number: 11, commit: "b".repeat(40) };
    const pending = {
      ...row,
      number: 12,
      commit: "c".repeat(40),
      status: "running",
    };
    mocks.recent.mockResolvedValue([row, pending, newer]);
    mocks.details.mockImplementation((number: number) =>
      Promise.resolve(number === 11 ? newer : row),
    );
    expect(
      await activities.selectImageRefreshSource("verified-ancestor"),
    ).toEqual({
      sourceRevision: newer.commit,
      sourceCiUrl: "https://ci.example/repos/1/pipeline/11",
    });
    expect(mocks.getBranch).not.toHaveBeenCalled();
  });
  test("ignores incomplete and manual pipeline details", async () => {
    const incomplete = {
      ...row,
      number: 11,
      commit: "b".repeat(40),
      workflows: [],
    };
    const forged = {
      ...row,
      number: 10,
      commit: "c".repeat(40),
      event: "manual",
    };
    mocks.recent.mockResolvedValue([
      row,
      { ...forged, event: "push" },
      incomplete,
    ]);
    mocks.details.mockImplementation((number: number) =>
      Promise.resolve(
        number === 11 ? incomplete : number === 10 ? forged : row,
      ),
    );
    expect(
      await activities.selectImageRefreshSource("verified-ancestor"),
    ).toEqual({
      sourceRevision: sha,
      sourceCiUrl: "https://ci.example/repos/1/pipeline/9",
    });
  });
});
