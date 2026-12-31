import {
  ROLES,
  type DerivedRole,
  type DiscordGuildId,
  type Permission,
} from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { match } from "ts-pattern";
import { Link } from "react-router";
import {
  ManageSection,
  NothingYet,
  SectionPending,
} from "#src/components/manage-server/manage-section.tsx";
import { useDiscordNames } from "#src/hooks/use-discord-names.ts";
import { relativeWhen } from "#src/lib/format/relative-time.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { accessSummary, auditPhrase } from "#src/lib/server/manage.ts";

const SHOWN_PLAYERS = 7;

export function PlayersSection(props: {
  guildId: DiscordGuildId;
  viewerId: string | undefined;
}) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.player.listPlayers.queryOptions(
      { guildId: props.guildId, limit: 100 },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  if (query.data === undefined) {
    return query.isError ? (
      <SectionPending
        state="error"
        title="Players didn’t load"
        onRetry={() => void query.refetch()}
      />
    ) : (
      <SectionPending state="loading" />
    );
  }
  const { items, nextCursor } = query.data;
  return (
    <ManageSection title="Players" variant="open">
      {items.length === 0 ? (
        <NothingYet>No players yet.</NothingYet>
      ) : (
        <ul
          aria-label="Players"
          className="m-0 flex list-none flex-wrap gap-2 p-0"
        >
          {items.slice(0, SHOWN_PLAYERS).map((player) => (
            <li key={player.id} className="max-w-full min-w-0">
              <Link
                to={`/g/${props.guildId}/players/${encodeURIComponent(player.alias)}`}
                className={`${chipVariants({ variant: "default" })} max-w-full`}
              >
                <PersonInitial
                  name={player.alias}
                  you={player.discordId === props.viewerId}
                  size="s"
                />
                <span className="truncate">{player.alias}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {items.length === 0 ? null : (
        <div>
          <Link
            to={`/g/${props.guildId}/players`}
            className={chipVariants({ variant: "ghost" })}
          >
            {nextCursor === null && items.length > SHOWN_PLAYERS
              ? `See all ${items.length.toString()}`
              : "See all"}
          </Link>
        </div>
      )}
    </ManageSection>
  );
}

function accessLine(
  role: DerivedRole,
  permissions: readonly Permission[],
): string {
  return match(role)
    .with("admin", () => "Can manage everything")
    .with("custom", () => accessSummary(permissions))
    .with("player", () => "Player")
    .otherwise((id) => ROLES.find((entry) => entry.id === id)?.label ?? id);
}

export function AccessSection(props: {
  guildId: DiscordGuildId;
  viewerId: string | undefined;
  /** The viewer's own name, when they own the server. */
  ownerName: string | undefined;
  canGrant: boolean;
}) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.roles.list.queryOptions(
      { guildId: props.guildId },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  if (query.data === undefined) {
    return query.isError ? (
      <SectionPending
        state="error"
        title="Access didn’t load"
        onRetry={() => void query.refetch()}
      />
    ) : (
      <SectionPending state="loading" />
    );
  }
  const members = query.data.filter(
    (member) =>
      !(
        props.ownerName !== undefined && member.discordUserId === props.viewerId
      ),
  );
  return (
    <ManageSection
      title="Who can change this"
      variant="open"
      action={
        <Link
          to={`/g/${props.guildId}/access`}
          className={chipVariants({ variant: "ghost" })}
        >
          {props.canGrant ? "Give access" : "See all"}
        </Link>
      }
    >
      {props.ownerName === undefined && members.length === 0 ? (
        <NothingYet>Server admins only.</NothingYet>
      ) : (
        <RowList aria-label="Who can change this">
          {props.ownerName === undefined ? null : (
            <SentenceRow
              key="owner"
              leading={<PersonInitial name={props.ownerName} you />}
              sentence={<b>{props.ownerName}</b>}
              detail="Owner"
            />
          )}
          {members.slice(0, 3).map((member) => (
            <SentenceRow
              key={member.discordUserId}
              leading={
                <PersonInitial
                  name={member.username}
                  you={member.discordUserId === props.viewerId}
                />
              }
              sentence={
                <b className="[overflow-wrap:anywhere]">{member.username}</b>
              }
              detail={accessLine(member.role, member.permissions)}
            />
          ))}
        </RowList>
      )}
    </ManageSection>
  );
}

export function ChangesSection(props: { guildId: DiscordGuildId }) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.subscription.listAuditLog.queryOptions(
      { guildId: props.guildId, limit: 3 },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  const rows = query.data?.items ?? [];
  const names = useDiscordNames(rows.map((row) => row.actorDiscordId));
  const [nowMs] = useState(() => Date.now());
  if (query.data === undefined) {
    return query.isError ? (
      <SectionPending
        state="error"
        title="Changes didn’t load"
        onRetry={() => void query.refetch()}
      />
    ) : (
      <SectionPending state="loading" />
    );
  }
  return (
    <ManageSection
      title="Latest changes"
      variant="open"
      action={
        rows.length === 0 ? undefined : (
          <Link
            to={`/g/${props.guildId}/audit`}
            className={chipVariants({ variant: "ghost" })}
          >
            See all
          </Link>
        )
      }
    >
      {rows.length === 0 ? (
        <NothingYet>No changes yet.</NothingYet>
      ) : (
        <RowList aria-label="Latest changes">
          {rows.map((row) => {
            const actor =
              names.resolve(row.actorDiscordId)?.displayName ?? "Someone";
            return (
              <SentenceRow
                key={row.id}
                leading={<PersonInitial name={actor} />}
                sentence={
                  <b className="[overflow-wrap:anywhere]">
                    {actor} {auditPhrase(row.action, row.payload)}
                  </b>
                }
                detail={relativeWhen(new Date(row.createdAt).getTime(), nowMs)}
              />
            );
          })}
        </RowList>
      )}
    </ManageSection>
  );
}
