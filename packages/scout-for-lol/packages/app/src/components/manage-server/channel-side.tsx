import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { CompetitionRow } from "#src/components/manage-server/competitions-panel.tsx";
import { ManageSection } from "#src/components/manage-server/manage-section.tsx";
import {
  ReportSwitches,
  useReports,
} from "#src/components/manage-server/report-switches.tsx";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { scheduleLabel } from "#src/lib/server/manage.ts";

/** The reports and running competitions that post to one channel. */
export function useChannelExtras(props: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  readReports: boolean;
  readCompetitions: boolean;
}) {
  const trpc = useTRPC();
  const reports = useReports(props.guildId, props.readReports);
  const competitions = useQuery(
    trpc.competition.list.queryOptions(
      { guildId: props.guildId, activeOnly: true, limit: 100 },
      { enabled: props.readCompetitions, staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  return {
    reports: (reports.data ?? []).filter(
      (report) => report.channelId === props.channelId,
    ),
    competitions: (competitions.data?.items ?? []).filter(
      (competition) => competition.channelId === props.channelId,
    ),
    failed: reports.isError || competitions.isError,
  };
}

export function AlsoPostsHere(props: {
  guildId: DiscordGuildId;
  extras: ReturnType<typeof useChannelExtras>;
}) {
  const { reports: here, competitions: running, failed } = props.extras;
  if (!failed && here.length === 0 && running.length === 0) return null;
  return (
    <ManageSection title="Also posts here" variant="open">
      {failed ? (
        <p role="alert" className="m-0 text-scout-danger">
          Some of this didn’t load.
        </p>
      ) : null}
      {here.length === 0 ? null : (
        <ReportSwitches
          guildId={props.guildId}
          reports={here}
          detail={(report) => scheduleLabel(report.cronExpression)}
        />
      )}
      {running.length === 0 ? null : (
        <RowList aria-label="Competitions">
          {running.map((competition) => (
            <CompetitionRow
              key={competition.id}
              guildId={props.guildId}
              competition={competition}
            />
          ))}
        </RowList>
      )}
    </ManageSection>
  );
}

/** The filter the whole channel shares, opening the form that changes it. */
export function ChannelGames(props: {
  label: string;
  onChange: (() => void) | undefined;
}) {
  return (
    <ManageSection title="Games posted here" variant="open">
      {props.onChange === undefined ? (
        <p className="m-0">{props.label}</p>
      ) : (
        <button
          type="button"
          aria-haspopup="dialog"
          className={`${chipVariants({ variant: "default" })} w-full justify-between`}
          onClick={props.onChange}
        >
          <span className="truncate">{props.label}</span>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
      )}
    </ManageSection>
  );
}

export function ChannelFolds(props: {
  count: number;
  onMove: (() => void) | undefined;
  stop:
    | { pending: boolean; failures: readonly string[]; onStop: () => void }
    | undefined;
}) {
  const { stop } = props;
  if (props.count === 0) return null;
  return (
    <div className="grid gap-2">
      {props.onMove === undefined ? null : (
        <Fold summary="Move everything to another channel">
          <button
            type="button"
            aria-haspopup="dialog"
            className={chipVariants({ variant: "default" })}
            onClick={props.onMove}
          >
            Choose a channel
          </button>
        </Fold>
      )}
      {stop === undefined ? null : (
        <Fold
          summary={<span className="text-scout-danger">Stop posting here</span>}
        >
          <div className="grid justify-items-start gap-2">
            <button
              type="button"
              className={chipVariants({ variant: "default" })}
              disabled={stop.pending}
              onClick={stop.onStop}
            >
              {stop.pending ? "Stopping…" : "Remove everyone from this channel"}
            </button>
            {stop.failures.map((failure) => (
              <p key={failure} role="alert" className="m-0 text-scout-danger">
                {failure}
              </p>
            ))}
          </div>
        </Fold>
      )}
    </div>
  );
}
