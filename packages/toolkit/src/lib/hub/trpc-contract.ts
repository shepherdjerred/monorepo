import type { SnapshotResponse } from "@shepherdjerred/ops-model/snapshot.ts";
import type {
  TRPCBuiltRouter,
  TRPCDefaultErrorShape,
  TRPCMutationProcedure,
  TRPCQueryProcedure,
} from "@trpc/server";

type HubRootTypes = {
  ctx: object;
  meta: object;
  errorShape: TRPCDefaultErrorShape;
  transformer: false;
};

export type HubAlertsListInput = {
  cursor?: string | undefined;
  limit?: number | undefined;
  scope?: "ops" | "house" | "all" | undefined;
  lifecycleState?: "open" | "resolved" | undefined;
  suppressionState?:
    | "none"
    | "silenced"
    | "inhibited"
    | "unprocessed"
    | undefined;
  severity?: "critical" | "warning" | "info" | "unknown" | undefined;
  alertname?: string | undefined;
  namespace?: string | undefined;
  search?: string | undefined;
  label?: Record<string, string> | undefined;
  openedFrom?: string | undefined;
  openedTo?: string | undefined;
  resolvedFrom?: string | undefined;
  resolvedTo?: string | undefined;
};

export type HubAlertByIdInput = {
  id: string;
  cursor?: string | undefined;
  limit?: number | undefined;
};

export type HubOpsSnapshotInput =
  | {
      consumer?: "web" | "digest" | undefined;
      includeExperiments?: boolean | undefined;
    }
  | undefined;

export type HubPromotionNewsReviewInput =
  | { action: "list" | "resume-scan" }
  | { action: "show"; id: string }
  | { action: "reject"; id: string; revision: string }
  | { action: "approve"; id: string; revision: string; targetIds: string[] }
  | {
      action: "revise";
      id: string;
      revision: string;
      targetId: string;
      body: string;
      title?: string | undefined;
    };

/**
 * Type-only subset of Hub's (`@shepherdjerred/alert-dashboard`) `/trpc` router
 * used by `toolkit`. Kept local so `toolkit` does not create a workspace cycle
 * through `@shepherdjerred/agents` (`alert-dashboard -> agents -> toolkit`).
 */
export type HubToolkitRouter = TRPCBuiltRouter<
  HubRootTypes,
  {
    alerts: {
      list: TRPCQueryProcedure<{
        input: HubAlertsListInput;
        output: unknown;
        meta: object;
      }>;
      byId: TRPCQueryProcedure<{
        input: HubAlertByIdInput;
        output: unknown;
        meta: object;
      }>;
    };
    ops: {
      snapshot: TRPCQueryProcedure<{
        input: HubOpsSnapshotInput;
        output: SnapshotResponse;
        meta: object;
      }>;
    };
    promotion: {
      newsReview: TRPCMutationProcedure<{
        input: HubPromotionNewsReviewInput;
        output: unknown;
        meta: object;
      }>;
    };
  }
> & { readonly __wireContract?: never };
