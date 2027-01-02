import type { DiscordGuildId } from "@scout-for-lol/data";
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { NothingYet } from "#src/components/manage-server/manage-section.tsx";
import { ServerPageTitle } from "#src/components/manage-server/server-page-title.tsx";
import { relativeWhenInline } from "#src/lib/format/relative-time.ts";
import {
  auditPhrase,
  dayLabel,
  isAuditKind,
  type AuditKind,
  type AuditNames,
} from "#src/lib/server/audit-phrase.ts";

export type HistoryEntry = {
  id: number;
  createdAt: Date | string;
  actorDiscordId: string;
  action: string;
  targetChannelId: string | null;
  targetPlayerId: number | null;
  targetAccountId: number | null;
  payload?: unknown;
};

export type HistoryViewProps = {
  guildId: DiscordGuildId;
  entries: readonly HistoryEntry[];
  viewerId: string | undefined;
  channel: AuditNames["channel"];
  person: AuditNames["person"];
  /** Older changes can still be loaded. */
  more: { pending: boolean; load: () => void } | undefined;
};

const FILTERS: readonly { id: AuditKind | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "players", label: "Players" },
  { id: "channels", label: "Channels" },
  { id: "reports", label: "Reports" },
  { id: "access", label: "Access" },
];

const TIME = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

function actorName(props: HistoryViewProps, entry: HistoryEntry): string {
  return props.person(entry.actorDiscordId) ?? "Someone";
}

/** Everything the log holds about one entry, as stored. */
function RawEntry(props: { id: string; entry: HistoryEntry }) {
  const { entry } = props;
  const fields = [
    ["Actor", entry.actorDiscordId],
    ["Action", entry.action],
    ["Channel", entry.targetChannelId],
    ["Player", entry.targetPlayerId?.toString() ?? null],
    ["Account", entry.targetAccountId?.toString() ?? null],
  ];
  return (
    <div id={props.id} className="grid min-w-0 gap-2 px-3 pb-3 text-sm">
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        {fields.map(([label, value]) =>
          value === null || value === undefined ? null : (
            <div key={label} className="contents">
              <dt className="text-scout-subtle">{label}</dt>
              <dd className="m-0 [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ),
        )}
      </dl>
      <pre className="m-0 max-w-full overflow-x-auto rounded-lg bg-[var(--scout-surface-inset)] p-3 text-xs">
        {JSON.stringify(entry.payload, null, 2)}
      </pre>
    </div>
  );
}

function EntryRow(props: HistoryViewProps & { entry: HistoryEntry }) {
  const { entry } = props;
  const [open, setOpen] = useState(false);
  const actor = actorName(props, entry);
  const sentence = `${actor} ${auditPhrase(entry.action, entry.payload, {
    targetChannelId: entry.targetChannelId,
    channel: props.channel,
    person: props.person,
  })}`;
  const at = new Date(entry.createdAt);
  const rawId = `history-${entry.id.toString()}`;
  return (
    <div className="min-w-0">
      <SentenceRow
        leading={
          <PersonInitial
            name={actor}
            you={entry.actorDiscordId === props.viewerId}
          />
        }
        sentence={<b className="[overflow-wrap:anywhere]">{sentence}</b>}
        detail={TIME.format(at)}
        trailing={
          <button
            type="button"
            className={`${chipVariants({ variant: "ghost" })} border-0`}
            aria-expanded={open}
            {...(open ? { "aria-controls": rawId } : {})}
            aria-label={`Details: ${sentence}, ${TIME.format(at)}`}
            onClick={() => {
              setOpen(!open);
            }}
          >
            <ChevronDown
              size={18}
              aria-hidden="true"
              className={open ? "rotate-180" : undefined}
            />
          </button>
        }
      />
      {open ? <RawEntry id={rawId} entry={entry} /> : null}
    </div>
  );
}

function byDay(entries: readonly HistoryEntry[], nowMs: number) {
  const days = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    const label = dayLabel(new Date(entry.createdAt).getTime(), nowMs);
    days.set(label, [...(days.get(label) ?? []), entry]);
  }
  return [...days.entries()];
}

/** What changed on a server, newest first, by day. */
export function HistoryView(props: HistoryViewProps) {
  const [filter, setFilter] = useState<AuditKind | "all">("all");
  const [nowMs] = useState(() => Date.now());
  const [latest] = props.entries;
  const shown =
    filter === "all"
      ? props.entries
      : props.entries.filter((entry) => isAuditKind(entry.action, filter));
  return (
    <FriendlyPage>
      <ServerPageTitle
        guildId={props.guildId}
        title="History"
        facts={
          latest === undefined
            ? "No changes yet."
            : `${actorName(props, latest)} made the last change, ${relativeWhenInline(new Date(latest.createdAt).getTime(), nowMs)}.`
        }
      />
      {latest === undefined ? null : (
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          {FILTERS.map((one) => (
            <Chip
              key={one.id}
              pressed={filter === one.id}
              onClick={() => {
                setFilter(one.id);
              }}
            >
              {one.label}
            </Chip>
          ))}
        </div>
      )}
      {latest === undefined ? null : (
        <Panel className="grid min-w-0 gap-4">
          {shown.length === 0 ? (
            <NothingYet>
              None in the latest {props.entries.length.toString()}.
            </NothingYet>
          ) : (
            byDay(shown, nowMs).map(([day, entries]) => (
              <section key={day} className="grid min-w-0 gap-2">
                <h2 className={SECTION_HEADING}>{day}</h2>
                <RowList aria-label={day}>
                  {entries.map((entry) => (
                    <EntryRow key={entry.id} {...props} entry={entry} />
                  ))}
                </RowList>
              </section>
            ))
          )}
        </Panel>
      )}
      {props.more === undefined ? null : (
        <div className="flex justify-center">
          <Chip disabled={props.more.pending} onClick={props.more.load}>
            {props.more.pending ? "Loading…" : "Load more"}
          </Chip>
        </div>
      )}
    </FriendlyPage>
  );
}
