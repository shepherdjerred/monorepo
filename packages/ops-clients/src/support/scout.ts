import type { Environment } from "@shepherdjerred/ops-model/support/contract.ts";
import {
  scoutRequesterId,
  scoutSourceChannel,
} from "@shepherdjerred/ops-model/support/scout.ts";
import { supportAdapterClient } from "./client.ts";

type ScoutIngestInput = Parameters<
  ReturnType<typeof supportAdapterClient>["scoutIngest"]["mutate"]
>[0];

type ScoutRequest = Omit<ScoutIngestInput, "environment" | "requesterId"> & {
  discordId: string;
};
type ScoutRejection = Parameters<
  ReturnType<
    typeof supportAdapterClient
  >["scoutNotifications"]["reject"]["mutate"]
>[0];

export function scoutSupportAdapter(
  environment: Environment,
  options: Parameters<typeof supportAdapterClient>[0],
) {
  const client = supportAdapterClient(options);
  const owner = (discordId: string) => ({
    environment,
    requesterId: scoutRequesterId(discordId),
  });
  return {
    attachments: (discordId: string) => ({
      client: client.scoutAttachments,
      owner: owner(discordId),
    }),
    requester: (discordId: string) => ({
      conversation: (before?: number) =>
        client.scoutConversation.query({
          ...owner(discordId),
          ...(before === undefined ? {} : { before }),
        }),
      unread: () => client.scoutUnread.query(owner(discordId)),
      markRead: (messageId: string) =>
        client.scoutMarkRead.mutate({ ...owner(discordId), messageId }),
      erase: () =>
        client.scoutErase.mutate({
          ...owner(discordId),
          confirmation: "DELETE",
        }),
    }),
    status: (source: ScoutIngestInput["source"]) =>
      client.scoutIntakeStatus.query({
        environment,
        channel: scoutSourceChannel(source),
      }),
    rejectDm: (
      input: Pick<ScoutRejection, "sourceId" | "reason"> & {
        discordId: string;
      },
    ) =>
      client.scoutNotifications.reject.mutate({
        environment,
        requesterId: scoutRequesterId(input.discordId),
        sourceId: input.sourceId,
        reason: input.reason,
      }),
    ingest: async ({ discordId, ...input }: ScoutRequest) => {
      const requesterId = scoutRequesterId(discordId);
      const receipt = await client.scoutIngest.mutate({
        ...input,
        environment,
        requesterId,
      });
      return { requesterId, receipt };
    },
  };
}
