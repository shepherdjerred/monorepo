import { DiscordMessageIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  type DiscordAccountId,
  type DiscordGuildId,
} from "@scout-for-lol/domain/identity/discord.ts";
import {
  createConsoleClient,
  type ConsoleClientOptions,
} from "@shepherdjerred/console-server/caller";
import {
  AdapterCaseSchema,
  DeliveryClaimSchema,
  DeliveryUpdateSchema,
  InboundSchema,
  RequesterHistorySchema,
  type DeliveryWork,
  type Environment,
  type IngressResult,
  type RequesterCase,
  type WriteReceipt,
} from "@shepherdjerred/support/contract";
import type { AppRouter } from "@shepherdjerred/support/router";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { DmStatus } from "#src/discord/utils/dm.ts";

type ScoutChannel = "scout-discord" | "scout-web";
type ScoutRequester = {
  readonly discordId: DiscordAccountId;
  readonly username?: string;
};
type Source = {
  readonly type: "dm" | "modal" | "web";
  readonly id: string;
};
type ScoutIntake = {
  readonly source: Source;
  readonly requester: ScoutRequester;
  readonly body: string;
  readonly serverId?: DiscordGuildId;
  /** An existing case selected by the authenticated caller. */
  readonly caseId?: string;
};

type Destination = {
  readonly channel: ScoutChannel;
  readonly id: string;
  readonly attemptId: string;
};

type ScoutDelivery = Omit<DeliveryWork, "requesterId"> &
  Destination & {
    readonly discordId: DiscordAccountId;
  };

type ScoutSupportOptions = Pick<ConsoleClientOptions, "url" | "fetch"> & {
  readonly environment: Environment;
  readonly tokens: Readonly<Record<ScoutChannel, string>>;
};

export type ScoutSupportAdapter = {
  readonly ingest: (input: ScoutIntake) => Promise<IngressResult>;
  readonly history: (discordId: DiscordAccountId) => Promise<RequesterCase[]>;
  readonly view: (
    discordId: DiscordAccountId,
    caseId: string,
  ) => Promise<RequesterCase>;
  readonly claim: (
    channel: ScoutChannel,
    workerId: string,
    requestId: string,
  ) => Promise<ScoutDelivery | null>;
  readonly settle: (
    delivery: Destination,
    outcome: DmStatus,
    externalReceipt?: string,
  ) => Promise<WriteReceipt>;
};

const RemoteCodeSchema = z.object({
  data: z.object({ code: z.string() }),
});

function failure(error: unknown): TRPCError {
  const code = RemoteCodeSchema.safeParse(error).data?.data.code;
  switch (code ?? "SERVICE_UNAVAILABLE") {
    case "NOT_FOUND":
      return new TRPCError({
        code: "NOT_FOUND",
        message: "Support case or delivery not found",
      });
    case "CONFLICT":
      return new TRPCError({
        code: "CONFLICT",
        message: "Support state changed. Refresh before retrying.",
      });
    case "BAD_REQUEST":
      return new TRPCError({
        code: "BAD_REQUEST",
        message: "Support rejected the request",
      });
    default:
      return new TRPCError({
        code: "SERVICE_UNAVAILABLE",
        message:
          "Support could not confirm the request. Retry with the same request ID.",
      });
  }
}

async function supportCall<Result>(
  action: () => Promise<Result>,
): Promise<Result> {
  try {
    return await action();
  } catch (error) {
    // Do not propagate the transport error. Response data can include customer text.
    throw failure(error);
  }
}

function requesterKey(discordId: DiscordAccountId): string {
  return "discord:" + DiscordAccountIdSchema.parse(discordId);
}

function dmRecipient(key: string): DiscordAccountId {
  if (key.startsWith("discord:")) {
    const result = DiscordAccountIdSchema.safeParse(
      key.slice("discord:".length),
    );
    if (result.success) return result.data;
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Support returned an unrecognized Scout recipient",
  });
}

function scope(environment: Environment, channel: ScoutChannel) {
  return { product: "scout", environment, channel } as const;
}

function payload(environment: Environment, input: ScoutIntake) {
  const key = requesterKey(input.requester.discordId);
  const channel = input.source.type === "web" ? "scout-web" : "scout-discord";
  const id =
    input.source.type === "web"
      ? z.uuid().parse(input.source.id)
      : DiscordMessageIdSchema.parse(input.source.id);
  return {
    channel,
    input: InboundSchema.parse({
      ...scope(environment, channel),
      requesterId: key,
      requester: input.requester.username ?? "Scout player",
      eventId: `${input.source.type}:${key}:${id}`,
      conversationId: key,
      caseId: input.caseId,
      title: "Scout support",
      body: input.body,
      context:
        input.serverId === undefined
          ? {}
          : {
              server: DiscordGuildIdSchema.parse(input.serverId),
            },
    }),
  } as const;
}

function deliveryState(outcome: DmStatus) {
  switch (outcome) {
    case "sent":
      return "delivered";
    case "dm_disabled":
    case "deferred":
    case "budget_exhausted":
      return "failed";
    case "failed":
    case "unknown":
      return "unknown";
  }
}

function validOrigin(options: ScoutSupportOptions): string {
  const origin = URL.parse(options.url);
  if (
    origin === null ||
    !["https:", "http:"].includes(origin.protocol) ||
    origin.username.length > 0 ||
    origin.password.length > 0 ||
    origin.search.length > 0 ||
    origin.hash.length > 0 ||
    origin.pathname !== "/"
  ) {
    throw new Error("Scout Support requires an HTTP(S) origin");
  }
  return origin.origin;
}

/**
 * Prepared transport for gateway and signed-in web requesters. The caller supplies
 * authenticated identity and durable source IDs. The legacy store still owns
 * intake, screenshots, mute enforcement, read state, and reconciliation until
 * one cutover can switch them together. Claiming work does not perform a DM.
 */
export function createScoutSupportAdapter(
  options: ScoutSupportOptions,
): ScoutSupportAdapter {
  const url = validOrigin(options);
  const { environment } = options;
  const send = options.fetch ?? fetch;
  const transport = (channel: ScoutChannel) => {
    const token = options.tokens[channel];
    if (token.trim().length === 0)
      throw new Error("Missing Scout Support credential");
    return createConsoleClient<AppRouter>({
      url,
      token,
      timeoutMs: 10_000,
      fetch: async (input, init) => send(input, { ...init, redirect: "error" }),
    }).adapters;
  };
  const targets = {
    "scout-discord": transport("scout-discord"),
    "scout-web": transport("scout-web"),
  };
  return {
    async ingest(event) {
      const { channel, input } = payload(environment, event);
      return supportCall(async () => targets[channel].ingest.mutate(input));
    },
    async history(discordId) {
      const input = RequesterHistorySchema.parse({
        ...scope(environment, "scout-web"),
        requesterId: requesterKey(discordId),
      });
      return supportCall(async () => targets["scout-web"].history.query(input));
    },
    async view(discordId, caseId) {
      const input = AdapterCaseSchema.parse({
        ...scope(environment, "scout-web"),
        id: caseId,
        requesterId: requesterKey(discordId),
      });
      return supportCall(async () => targets["scout-web"].get.query(input));
    },
    async claim(channel, workerId, requestId) {
      const input = DeliveryClaimSchema.parse({
        ...scope(environment, channel),
        workerId,
        requestId,
      });
      const claimed = await supportCall(async () =>
        targets[channel].claimDelivery.mutate(input),
      );
      if (claimed === null) return null;
      const { requesterId, ...work } = claimed;
      return { ...work, channel, discordId: dmRecipient(requesterId) };
    },
    async settle(delivery, outcome, externalReceipt) {
      const input = DeliveryUpdateSchema.parse({
        ...scope(environment, delivery.channel),
        id: delivery.id,
        attemptId: delivery.attemptId,
        state: deliveryState(outcome),
        externalReceipt,
      });
      return supportCall(async () =>
        targets[delivery.channel].updateDelivery.mutate(input),
      );
    },
  };
}
