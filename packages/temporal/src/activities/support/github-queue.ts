import {
  BodySchema,
  CaseIdSchema,
  RevisionSchema,
  type DeliveryWork,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";
import type { FetchLike } from "#lib/github-app-token.ts";
import type { CommentOutcome } from "./github-comment.ts";

const adapter = {
  product: "scout",
  environment: "prod",
  channel: "github-issue",
} as const;
const supportApi =
  "http://support.support.svc.cluster.local:7486/trpc/adapters.";
const DeliverySchema = z.object({
  id: z.uuid(),
  attemptId: z.uuid(),
  caseId: CaseIdSchema,
  conversationId: z.string().max(256),
  requesterId: z.string().max(256),
  body: BodySchema,
});
const ClaimSchema = z.object({
  result: z.object({ data: DeliverySchema.nullable() }),
});
const ReceiptSchema = z.object({
  result: z.object({
    data: z.object({ id: CaseIdSchema, revision: RevisionSchema }),
  }),
});
const PausedSchema = z.object({
  error: z.object({ message: z.literal("Support replies are paused") }),
});

export function createGitHubSupportQueue(input: {
  readonly token: string;
  readonly signal: AbortSignal;
  readonly fetch: FetchLike;
}) {
  async function post(
    procedure: "claimDelivery" | "updateDelivery",
    body: object,
  ) {
    try {
      const response = await input.fetch(supportApi + procedure, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...adapter, ...body }),
        redirect: "error",
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(5000)]),
      });
      const payload: unknown = await response.json();
      return { status: response.status, ok: response.ok, payload };
    } catch {
      throw new Error(
        `Support GitHub ${procedure} did not return a readable response`,
      );
    }
  }
  return {
    async claim(requestId: string): Promise<DeliveryWork | null> {
      const { status, ok, payload } = await post("claimDelivery", {
        requestId,
        workerId: "support-github-delivery",
      });
      if (status === 503 && PausedSchema.safeParse(payload).success)
        return null;
      const claim = ClaimSchema.safeParse(payload).data;
      if (!ok || claim === undefined) {
        throw new Error("Support GitHub delivery claim was rejected");
      }
      return claim.result.data;
    },
    async settle(work: DeliveryWork, outcome: CommentOutcome): Promise<void> {
      const { ok, payload } = await post("updateDelivery", {
        id: work.id,
        attemptId: work.attemptId,
        ...outcome,
      });
      if (!ok || !ReceiptSchema.safeParse(payload).success) {
        throw new Error("Support GitHub delivery settlement was rejected");
      }
    },
  };
}
