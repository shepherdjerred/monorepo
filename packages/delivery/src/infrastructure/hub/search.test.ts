import { describe, expect, it } from "vitest";
import { matchDeliverySearch, type DeliverySearchInputs } from "./search.ts";

const SAMPLE_INPUTS: DeliverySearchInputs = {
  approvals: [
    {
      id: "dep-approval-1",
      serviceId: "scout-for-lol",
      environmentId: "scout-for-lol/prod",
    },
  ],
  services: new Map([
    ["scout-for-lol", { title: "Scout for LoL" }],
    ["alert-dashboard", { title: "Hub" }],
  ]),
  deployments: [
    {
      id: "dep-run-42",
      serviceId: "scout-for-lol",
      environmentId: "scout-for-lol/beta",
      status: "succeeded",
      kind: "deploy",
    },
    {
      id: "dep-run-43",
      serviceId: "alert-dashboard",
      environmentId: "alert-dashboard/prod",
      status: "failed",
      kind: "rollback",
    },
  ],
  commits: [
    {
      sha: "abcdef1234567890",
      title: "feat(hub): wire federated search",
      author: "jerred",
      verdict: "passed",
    },
  ],
};

describe("matchDeliverySearch", () => {
  it("returns an empty list for blank queries", () => {
    expect(matchDeliverySearch(SAMPLE_INPUTS, "   ", 10)).toEqual({
      items: [],
    });
  });

  it("matches pending approvals, services, and deployments for a service query", () => {
    expect(matchDeliverySearch(SAMPLE_INPUTS, "scout", 10).items).toEqual([
      {
        id: "approval:dep-approval-1",
        kind: "approval",
        label: "Approval: scout-for-lol → scout-for-lol/prod",
        detail: "dep-approval-1",
        path: "/deployments/dep-approval-1",
      },
      {
        id: "service:scout-for-lol",
        kind: "service",
        label: "Scout for LoL",
        detail: "scout-for-lol · Delivery pipeline",
        path: "/pipelines/scout-for-lol",
      },
      {
        id: "deployment:dep-run-42",
        kind: "deployment",
        label: "scout-for-lol (scout-for-lol/beta)",
        detail: "succeeded · deploy",
        path: "/deployments/dep-run-42",
      },
    ]);
  });

  it("matches recent commits by sha, title, author, or verdict and enforces limit", () => {
    expect(matchDeliverySearch(SAMPLE_INPUTS, "federated", 10).items).toEqual([
      {
        id: "commit:abcdef1234567890",
        kind: "commit",
        label: "feat(hub): wire federated search",
        detail: "abcdef1 · passed",
        path: "/commits/abcdef1234567890",
      },
    ]);

    expect(matchDeliverySearch(SAMPLE_INPUTS, "scout", 2).items).toHaveLength(
      2,
    );
  });
});
