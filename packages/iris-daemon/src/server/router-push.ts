import { z } from "zod";
import {
  broadcastWebPush,
  loadOrCreateVapidKeys,
  type PushFetch,
} from "#src/node/web-push.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";

const t = irisTrpc;

const SubscribeInputSchema = z.object({
  endpoint: z
    .url()
    .refine((u) => u.startsWith("https://"), "HTTPS endpoint required"),
  keys: z.object({
    p256dh: z.string().min(40),
    auth: z.string().min(16),
  }),
  label: z.string().trim().min(1).max(80).default("Device"),
});

function extractEndpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

export function createPushRouter(options?: { readonly fetchImpl?: PushFetch }) {
  return t.router({
    status: t.procedure.query(async ({ ctx }) => {
      const keys = await loadOrCreateVapidKeys(ctx.config.secretsDir);
      const subscriptions = ctx.store.push.list().map((sub) => ({
        endpoint: sub.endpoint,
        endpointHost: extractEndpointHost(sub.endpoint),
        label: sub.label,
        createdAt: sub.createdAt,
        lastSuccessAt: sub.lastSuccessAt,
      }));
      return {
        publicKey: keys.publicKey,
        subscriptions,
      };
    }),

    subscribe: t.procedure
      .input(SubscribeInputSchema)
      .mutation(({ ctx, input }) => {
        ctx.store.push.upsert({
          endpoint: input.endpoint,
          p256dh: input.keys.p256dh,
          auth: input.keys.auth,
          label: input.label,
        });
        return { ok: true as const };
      }),

    unsubscribe: t.procedure
      .input(z.object({ endpoint: z.string().min(1) }))
      .mutation(({ ctx, input }) => {
        ctx.store.push.remove(input.endpoint);
        return { ok: true as const };
      }),

    sendTest: t.procedure.mutation(async ({ ctx }) =>
      broadcastWebPush({
        secretsDir: ctx.config.secretsDir,
        pushStore: ctx.store.push,
        publicOrigin: ctx.config.irisPublicUrl,
        payload: {
          title: "Iris Push Ready",
          body: `Test notification from ${ctx.config.hostName}.`,
          url: "/",
          tag: "iris-test",
          urgency: "high",
        },
        ...(options?.fetchImpl === undefined
          ? {}
          : { fetchImpl: options.fetchImpl }),
      }),
    ),
  });
}
