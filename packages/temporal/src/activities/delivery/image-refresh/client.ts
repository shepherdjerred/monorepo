import { z } from "zod";
import { deliveryRequest } from "#lib/delivery/client.ts";

const ImageRefreshIntent = z.object({
  id: z.uuid(),
  serviceId: z.string().min(1),
  sourceRevision: z.string().regex(/^[a-f0-9]{40}$/u),
  sourceCiUrl: z.url(),
  runnerImage: z
    .string()
    .regex(/^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u),
  jobNamespace: z.string().nullable(),
  jobName: z.string().nullable(),
  jobUid: z.string().nullable(),
  specFingerprint: z.string().nullable(),
  state: z.enum([
    "requested",
    "bound",
    "succeeded",
    "failed",
    "canceled",
    "superseded",
  ]),
});

export type ImageRefreshIntent = z.infer<typeof ImageRefreshIntent>;
export const ImageRefreshReadiness = z
  .object({
    ready: z.boolean(),
    sourcePolicy: z.enum(["head", "verified-ancestor"]).default("head"),
  })
  .strict();

/** Both operations are idempotent in Delivery's durable request store. */
export const imageRefreshDeliveryActivities = {
  async listImageRefreshServices(sourceRevision: string): Promise<string[]> {
    const response = await deliveryRequest(
      `image-refresh/services?sourceRevision=${encodeURIComponent(sourceRevision)}`,
      z.object({ services: z.array(z.string().min(1)).min(1) }).strict(),
    );
    if (
      new Set(response.services).size !== response.services.length ||
      response.services.some(
        (service, index) =>
          index > 0 && service <= (response.services[index - 1] ?? ""),
      )
    )
      throw new Error(
        "Delivery returned an invalid image refresh service list",
      );
    return response.services;
  },
  async imageRefreshReadiness() {
    const result = await deliveryRequest(
      "image-refresh/readiness",
      ImageRefreshReadiness,
    );
    return result;
  },
  async getActiveImageRefreshIntent(): Promise<ImageRefreshIntent | null> {
    return await deliveryRequest(
      "image-refresh/intents/active",
      ImageRefreshIntent.nullable(),
    );
  },
  async getImageRefreshIntent(id: string): Promise<ImageRefreshIntent> {
    const intent = await deliveryRequest(
      `image-refresh/intents/${encodeURIComponent(id)}`,
      ImageRefreshIntent,
    );
    if (intent.id !== id)
      throw new Error("Delivery returned a mismatched image refresh intent");
    return intent;
  },
  async createImageRefreshIntent(input: {
    requestId: string;
    serviceId: string;
    sourceRevision: string;
    sourceCiUrl: string;
  }): Promise<ImageRefreshIntent> {
    const intent = await deliveryRequest(
      "image-refresh/intents",
      ImageRefreshIntent,
      input,
    );
    if (
      intent.id !== input.requestId ||
      intent.serviceId !== input.serviceId ||
      intent.sourceRevision !== input.sourceRevision ||
      intent.sourceCiUrl !== input.sourceCiUrl
    )
      throw new Error("Delivery returned a mismatched image refresh intent");
    return intent;
  },
  async bindImageRefreshIntent(input: {
    id: string;
    namespace: string;
    name: string;
    uid: string;
    specFingerprint: string;
  }): Promise<ImageRefreshIntent> {
    const intent = await deliveryRequest(
      `image-refresh/intents/${encodeURIComponent(input.id)}/bind-job`,
      ImageRefreshIntent,
      {
        namespace: input.namespace,
        name: input.name,
        uid: input.uid,
        specFingerprint: input.specFingerprint,
        requestId: input.id,
      },
    );
    if (
      intent.state !== "bound" ||
      intent.id !== input.id ||
      intent.jobNamespace !== input.namespace ||
      intent.jobName !== input.name ||
      intent.jobUid !== input.uid ||
      intent.specFingerprint !== input.specFingerprint
    )
      throw new Error("Delivery returned a mismatched image refresh binding");
    return intent;
  },
  async settleImageRefreshIntent(id: string): Promise<ImageRefreshIntent> {
    let intent: ImageRefreshIntent;
    try {
      intent = await deliveryRequest(
        `image-refresh/intents/${encodeURIComponent(id)}/settle`,
        ImageRefreshIntent,
        {},
      );
    } catch (error) {
      // Recovery may cancel after settlement read the bound record but before
      // its verifier returns. Only an authoritative matching readback fences it.
      const current = await deliveryRequest(
        `image-refresh/intents/${encodeURIComponent(id)}`,
        ImageRefreshIntent,
      ).catch(() => null);
      if (current?.id === id && current.state === "canceled") return current;
      throw error;
    }
    if (
      intent.id !== id ||
      !["succeeded", "failed", "superseded", "canceled"].includes(intent.state)
    )
      throw new Error(
        "Delivery returned a mismatched image refresh settlement",
      );
    return intent;
  },
  async cancelImageRefreshIntent(id: string): Promise<ImageRefreshIntent> {
    const intent = await deliveryRequest(
      `image-refresh/intents/${encodeURIComponent(id)}/cancel`,
      ImageRefreshIntent,
      {},
    );
    if (intent.id !== id || intent.state !== "canceled")
      throw new Error(
        "Delivery returned a mismatched image refresh cancellation",
      );
    return intent;
  },
  async recoverTerminalImageRefreshIntent(
    id: string,
  ): Promise<ImageRefreshIntent> {
    z.uuid().parse(id);
    const intent = await deliveryRequest(
      `image-refresh/intents/${encodeURIComponent(id)}/recover-terminal`,
      ImageRefreshIntent,
      {},
    );
    if (intent.id !== id || intent.state !== "canceled")
      throw new Error("Delivery returned a mismatched terminal recovery");
    return intent;
  },
};
export type ImageRefreshDeliveryActivities =
  typeof imageRefreshDeliveryActivities;
