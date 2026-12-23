import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Send } from "lucide-react";
import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import { Button } from "@scout-for-lol/design-system/components/button";
import { useTRPC } from "#src/lib/query/trpc.ts";

type PostableGuild = {
  readonly id: string;
  readonly name: string;
};

type PostableChannelOption = {
  readonly id: string;
  readonly name: string;
};

function PostToDiscordDialog(props: {
  readonly guilds: readonly PostableGuild[];
  readonly activeGuildId: string | null;
  readonly channels: readonly PostableChannelOption[];
  readonly activeChannelId: string | null;
  readonly loadingChannels: boolean;
  readonly pending: boolean;
  readonly errorMessage: string | null;
  readonly onSelectGuild: (guildId: string) => void;
  readonly onSelectChannel: (channelId: string) => void;
  readonly onCancel: () => void;
  readonly onPost: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-label="Post answer to Discord"
      className="absolute bottom-9 left-0 z-20 w-64 space-y-2 rounded-lg border border-scout-border bg-scout-surface p-3 text-xs shadow-md"
    >
      {props.guilds.length > 1 && (
        <label className="flex flex-col gap-1">
          <span className="font-medium text-scout-subtle">Server</span>
          <select
            name="guildId"
            value={props.activeGuildId ?? ""}
            onChange={(event) => {
              props.onSelectGuild(event.target.value);
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-canvas px-2 text-xs text-scout-ink"
          >
            {props.guilds.map((guild) => (
              <option key={guild.id} value={guild.id}>
                {guild.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex flex-col gap-1">
        <span className="font-medium text-scout-subtle">Channel</span>
        <select
          name="channelId"
          value={props.activeChannelId ?? ""}
          disabled={props.loadingChannels || props.channels.length === 0}
          onChange={(event) => {
            props.onSelectChannel(event.target.value);
          }}
          className="h-8 rounded-md border border-scout-border bg-scout-canvas px-2 text-xs text-scout-ink"
        >
          {props.channels.length === 0 ? (
            <option value="">
              {props.loadingChannels
                ? "Loading channels…"
                : "No available channels"}
            </option>
          ) : (
            props.channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                #{channel.name}
              </option>
            ))
          )}
        </select>
      </label>
      {props.errorMessage !== null && (
        <p className="text-xs text-scout-danger">{props.errorMessage}</p>
      )}
      <div className="flex justify-end gap-1.5 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          className="h-7 px-2.5 text-xs"
          disabled={
            props.pending ||
            props.activeGuildId === null ||
            props.activeChannelId === null
          }
          onClick={props.onPost}
        >
          {props.pending ? "Posting…" : "Post"}
        </Button>
      </div>
    </div>
  );
}

type ManageableGuildCandidate = PostableGuild & {
  readonly isDiscordAdmin: boolean;
  readonly permissions: readonly {
    readonly resource: string;
    readonly action: string;
  }[];
};

function canPostToGuild(guild: ManageableGuildCandidate): boolean {
  return (
    guild.isDiscordAdmin ||
    guild.permissions.some(
      (permission) =>
        permission.resource === "reports" &&
        (permission.action === "run" || permission.action === "create"),
    )
  );
}

function resolveActiveOptionId(
  selectedId: string | null,
  options: readonly { readonly id: string }[],
): string | null {
  if (
    selectedId !== null &&
    options.some((option) => option.id === selectedId)
  ) {
    return selectedId;
  }
  return options[0]?.id ?? null;
}

export function PostToDiscordButton(props: {
  readonly conversationId: string;
  readonly answerId: string;
}) {
  const trpc = useTRPC();
  const [open, setOpen] = useState(false);
  const [selectedGuildId, setSelectedGuildId] = useState<string | null>(null);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    null,
  );
  const [postedChannelName, setPostedChannelName] = useState<string | null>(
    null,
  );

  const guildsQuery = useQuery(trpc.guild.listManageable.queryOptions());
  const postableGuilds = (guildsQuery.data ?? []).filter((guild) =>
    canPostToGuild(guild),
  );
  const activeGuildId = resolveActiveOptionId(selectedGuildId, postableGuilds);

  const channelsQuery = useQuery({
    ...trpc.guild.listChannels.queryOptions({
      guildId: activeGuildId ?? "",
    }),
    enabled: open && activeGuildId !== null,
  });
  const channels = channelsQuery.data ?? [];
  const activeChannelId = resolveActiveOptionId(selectedChannelId, channels);

  const postMutation = useMutation(
    trpc.explore.postMessageToDiscord.mutationOptions(),
  );

  if (postableGuilds.length === 0) return null;

  function handlePost(): void {
    if (activeGuildId === null || activeChannelId === null) return;
    const channelName =
      channels.find((channel) => channel.id === activeChannelId)?.name ??
      activeChannelId;
    postMutation.mutate(
      {
        guildId: DiscordGuildIdSchema.parse(activeGuildId),
        channelId: DiscordChannelIdSchema.parse(activeChannelId),
        conversationId: props.conversationId,
        messageId: props.answerId,
      },
      {
        onSuccess: () => {
          setPostedChannelName(channelName);
          setOpen(false);
        },
      },
    );
  }

  return (
    <div className="relative flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 gap-1.5 px-2 text-xs text-scout-subtle hover:text-scout-ink"
        aria-label="Post to Discord"
        title="Post to Discord"
        aria-expanded={open}
        onClick={() => {
          setPostedChannelName(null);
          setOpen((current) => !current);
        }}
      >
        <Send className="size-3.5" aria-hidden="true" />
        <span>
          {postedChannelName === null
            ? "Post to Discord"
            : `Posted to #${postedChannelName}`}
        </span>
      </Button>

      {open && (
        <PostToDiscordDialog
          guilds={postableGuilds}
          activeGuildId={activeGuildId}
          channels={channels}
          activeChannelId={activeChannelId}
          loadingChannels={channelsQuery.isLoading}
          pending={postMutation.isPending}
          errorMessage={postMutation.error?.message ?? null}
          onSelectGuild={(guildId) => {
            setSelectedGuildId(guildId);
            setSelectedChannelId(null);
          }}
          onSelectChannel={setSelectedChannelId}
          onCancel={() => {
            setOpen(false);
          }}
          onPost={handlePost}
        />
      )}
    </div>
  );
}
