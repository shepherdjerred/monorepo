import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SERVICE_CATALOG } from "@shepherdjerred/ops-model/catalog.ts";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { ServiceDetail } from "#shared/ops-schema";
import {
  DeliveryReadinessPanel,
  computeServiceDeliveryReadiness,
} from "./delivery-readiness-panel.tsx";

function sampleDetail(serviceId: string): ServiceDetail {
  const service = SERVICE_CATALOG.services.find((s) => s.id === serviceId);
  if (service === undefined) {
    throw new Error(`Missing service ${serviceId} in catalog`);
  }
  return {
    service,
    snapshotGeneratedAt: null,
    signals: [],
    changes: [],
    links: [],
  };
}

describe("DeliveryReadinessPanel", () => {
  test("computes declared vs accepted revisions, pending approvals, and blocked prerequisite edges", () => {
    const detail: ServiceDetail = {
      ...sampleDetail("tracker"),
      signals: [
        {
          id: "sig-approval-1",
          source: "argocd",
          section: "delivery",
          service: "tracker",
          kind: "delivery-approval",
          severity: "warning",
          needsMe: true,
          title: "Pending approval for tracker/prod",
          attributes: {
            environment: "tracker/prod",
            acceptedRecipeRevisionId: "tracker/prod/1",
          },
          links: [],
        },
      ],
    };

    const readiness = computeServiceDeliveryReadiness("tracker", detail, {
      nodes: [],
      workloadSummary: { total: 1, healthy: 1, degraded: 0, retainedPools: 0 },
      workloads: [],
      databases: [],
      zpools: [],
      nvmeDrives: [],
      seaweedfs: {
        volumeCount: 0,
        maxVolumes: 1,
        backupLagSeconds: null,
        bucketsCount: 0,
      },
      argoApps: [
        {
          name: "tracker",
          namespace: "tracker",
          syncStatus: "Synced",
          healthStatus: "Healthy",
          revision: "abc123",
          autoSync: true,
        },
        {
          name: "argocd",
          namespace: "argocd",
          syncStatus: "OutOfSync",
          healthStatus: "Progressing",
          revision: "def456",
          autoSync: true,
        },
      ],
    });

    expect(readiness.environments.length).toBeGreaterThan(0);
    const prod = readiness.environments.find(
      (env) => env.id === "tracker/prod",
    );
    expect(prod).toBeDefined();
    expect(prod?.pendingApprovals).toEqual([
      "Pending approval for tracker/prod",
    ]);
    expect(
      prod?.inboundEdges.some((edge) => edge.prerequisite === "argocd/prod"),
    ).toBe(true);
    expect(readiness.blockedEdgesTotal).toBeGreaterThan(0);
  });

  test("renders DeliveryReadinessPanel cleanly with console-ui components", () => {
    const html = renderToString(
      <QueryClientProvider client={new QueryClient()}>
        <DeliveryReadinessPanel detail={sampleDetail("tracker")} />
      </QueryClientProvider>,
    );
    expect(html).toContain("Delivery readiness");
    expect(html).toContain("tracker/prod");
    expect(html).toContain("Open in Delivery");
  });
});
