import type { DiscordGuildId } from "@scout-for-lol/data";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useHref, useNavigate } from "react-router";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** The title of one of a server's pages, with the way back to the server. */
export function ServerPageTitle(props: {
  guildId: DiscordGuildId;
  title: string;
  facts?: ReactNode;
  actions?: ReactNode;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const serverPath = `/g/${props.guildId}`;
  const href = useHref(serverPath);
  const guilds = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const name =
    guilds.data?.find((guild) => guild.id === props.guildId)?.name ?? "Server";
  return (
    <PageTitle
      title={props.title}
      back={{
        label: name,
        href,
        onClick: (event) => {
          event.preventDefault();
          void navigate(serverPath);
        },
      }}
      {...(props.facts === undefined ? {} : { facts: props.facts })}
      {...(props.actions === undefined ? {} : { actions: props.actions })}
    />
  );
}
