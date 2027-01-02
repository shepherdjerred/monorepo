import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import {
  CompetitionIdSchema,
  type CompetitionId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Hash } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { CompetitionParticipantsPanel } from "#src/components/competition/competition-participants-panel.tsx";
import { CompetitionPeriod } from "#src/components/competition/competition-period.tsx";
import { CompetitionStandings } from "#src/components/competition/competition-standings.tsx";
import {
  SECTION_HEADING,
  TWO_COLUMNS,
} from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useRouteLink } from "#src/hooks/use-route-link.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import {
  howToWin,
  leaderPhrase,
  resultSentence,
  yourPlace,
  type Standing,
} from "#src/lib/competitions/standings.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import { dateRange, scheduleIn, timeLine } from "#src/lib/competitions/when.ts";
import { channelLabel } from "#src/lib/format/format.ts";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";

type Competition = RouterOutputs["competition"]["get"];

const VISIBILITY_FACT = {
  OPEN: "Anyone can join",
  INVITE_ONLY: "Invite only",
  SERVER_WIDE: "Everyone is in",
} as const;

/** The one line under the title: who leads, and how long is left. */
function headline(
  competition: Competition,
  entries: readonly Standing[],
  myPlayerId: number | undefined,
  nowMs: number,
): string {
  const when = timeLine(competition, nowMs);
  const lead = leaderPhrase(entries, competition.criteria, myPlayerId);
  if (competition.status === "ENDED") {
    return resultSentence(entries, competition.criteria) ?? `${when}.`;
  }
  if (lead === undefined || competition.status !== "ACTIVE") return `${when}.`;
  return `${lead}, with ${when.toLowerCase()}.`;
}

/** One competition: the standings, the rule, and what can be done with it. */
export function CompetitionView(props: {
  guildId: DiscordGuildId;
  competition: Competition;
}) {
  const { guildId, competition } = props;
  const competitionId: CompetitionId = CompetitionIdSchema.parse(
    competition.id,
  );
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const link = useRouteLink();
  const { perms } = usePermissions(guildId);
  const [nowMs] = useState(() => Date.now());
  const [playersOpen, setPlayersOpen] = useState(false);

  const me = useQuery(trpc.auth.me.queryOptions());
  const myPlayerId = competition.participants.find(
    (participant) =>
      me.data !== undefined && participant.discordId === me.data.discordId,
  )?.playerId;

  const leaderboardKey = trpc.competition.leaderboard.queryKey({
    guildId,
    competitionId,
  });
  const leaderboard = useQuery(
    trpc.competition.leaderboard.queryOptions(
      { guildId, competitionId },
      { enabled: competition.status !== "DRAFT" },
    ),
  );
  const refresh = useMutation(
    trpc.competition.refreshLeaderboard.mutationOptions({
      meta: analyticsMeta("competition_leaderboard_refreshed"),
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: leaderboardKey });
        void queryClient.invalidateQueries({
          queryKey: trpc.competition.analysis.pathKey(),
        });
      },
    }),
  );
  const entries = leaderboard.data?.entries ?? [];
  const live =
    competition.status === "DRAFT" || competition.status === "ACTIVE";
  return (
    <FriendlyPage>
      <PageTitle
        title={competition.title}
        facts={headline(competition, entries, myPlayerId, nowMs)}
        back={{
          label: "Competitions",
          ...link(`/g/${guildId}/competitions`),
        }}
        actions={
          <HeadActions
            guildId={guildId}
            competition={competition}
            onInvite={() => {
              setPlayersOpen(true);
              requestAnimationFrame(() => {
                document
                  .querySelector<HTMLElement>("#competition-invite-member")
                  ?.focus();
              });
            }}
          />
        }
      />
      <div className={TWO_COLUMNS}>
        <CompetitionStandings
          status={competition.status}
          criteria={competition.criteria}
          leaderboard={leaderboard.data}
          isLoading={leaderboard.isLoading}
          loadError={leaderboard.error?.message}
          onRetry={() => void leaderboard.refetch()}
          myPlayerId={myPlayerId}
          refresh={
            competition.status === "ACTIVE" &&
            perms.can("competitions", "refresh")
              ? {
                  busy: refresh.isPending,
                  error: refresh.error?.message,
                  run: () => {
                    refresh.mutate({ guildId, competitionId });
                  },
                }
              : undefined
          }
        />
        <div className="grid min-w-0 gap-6">
          <Rule competition={competition} nowMs={nowMs} />
          <YourPlace
            text={yourPlace(entries, competition.criteria, myPlayerId)}
          />
          <PostingIn guildId={guildId} competition={competition} />
          <div className="grid gap-3">
            <PeriodFold
              guildId={guildId}
              competition={competition}
              chartVersion={leaderboard.data?.calculatedAt}
            />
            <Fold
              summary={
                live && perms.can("competitions", "invite")
                  ? "Manage players"
                  : "Players"
              }
              open={playersOpen}
              onToggle={(event) => {
                setPlayersOpen(event.currentTarget.open);
              }}
            >
              <CompetitionParticipantsPanel
                guildId={guildId}
                competitionId={competitionId}
                status={competition.status}
                visibility={competition.visibility}
                maxParticipants={competition.maxParticipants}
                participants={competition.participants}
                onChanged={() => {
                  void queryClient.invalidateQueries({
                    queryKey: trpc.competition.get.queryKey({
                      guildId,
                      competitionId,
                    }),
                  });
                }}
              />
            </Fold>
            {live && perms.can("competitions", "cancel") ? (
              <CancelCompetition
                guildId={guildId}
                competitionId={competitionId}
                title={competition.title}
              />
            ) : null}
          </div>
        </div>
      </div>
    </FriendlyPage>
  );
}

function isLive(competition: Competition): boolean {
  return competition.status === "DRAFT" || competition.status === "ACTIVE";
}

/** Edit and Invite, for whoever may do them while it can still change. */
function HeadActions(props: {
  guildId: DiscordGuildId;
  competition: Competition;
  onInvite: () => void;
}) {
  const { guildId, competition } = props;
  const { perms } = usePermissions(guildId);
  if (!isLive(competition)) return null;
  return (
    <>
      {perms.can("competitions", "update") ? (
        <Link
          to={`/g/${guildId}/competitions/${competition.id.toString()}/edit`}
          className={chipVariants({ variant: "ghost" })}
        >
          Edit
        </Link>
      ) : null}
      {competition.visibility !== "SERVER_WIDE" &&
      perms.can("competitions", "invite") ? (
        <Chip variant="go" onClick={props.onInvite}>
          Invite someone
        </Chip>
      ) : null}
    </>
  );
}

/** Scores over other dates, once there are games to score. */
function PeriodFold(props: {
  guildId: DiscordGuildId;
  competition: Competition;
  chartVersion: string | undefined;
}) {
  const { guildId, competition } = props;
  const { perms } = usePermissions(guildId);
  if (competition.status === "DRAFT") return null;
  return (
    <Fold summary="Look at another period">
      <CompetitionPeriod
        guildId={guildId}
        competitionId={CompetitionIdSchema.parse(competition.id)}
        startDate={competition.startDate}
        endDate={competition.endDate}
        analysisTimezone={competition.analysisTimezone}
        canSaveTimezone={perms.can("competitions", "update")}
        chartVersion={props.chartVersion}
      />
    </Fold>
  );
}

function Rule(props: { competition: Competition; nowMs: number }) {
  const { competition } = props;
  return (
    <section aria-labelledby="how-h" className="grid gap-1">
      <h2 id="how-h" className={SECTION_HEADING}>
        How to win
      </h2>
      <p className="m-0 font-display text-2xl leading-tight [overflow-wrap:anywhere]">
        {howToWin(competition.criteria)}
      </p>
      <p className="m-0 text-scout-subtle">
        {[
          dateRange(competition, props.nowMs),
          VISIBILITY_FACT[competition.visibility],
          ...(competition.gameVariant === "CLASSIC" ? ["League Classic"] : []),
        ].join(" · ")}
      </p>
      {competition.description === howToWin(competition.criteria) ? null : (
        <p className="m-0 text-scout-subtle [overflow-wrap:anywhere]">
          {competition.description}
        </p>
      )}
    </section>
  );
}

function YourPlace(props: { text: string | undefined }) {
  if (props.text === undefined) return null;
  return (
    <section aria-labelledby="you-h" className="grid gap-1">
      <h2 id="you-h" className={SECTION_HEADING}>
        You
      </h2>
      <p className="m-0 font-display text-2xl leading-tight [overflow-wrap:anywhere]">
        {props.text}
      </p>
    </section>
  );
}

function PostingIn(props: {
  guildId: DiscordGuildId;
  competition: Competition;
}) {
  const { competition } = props;
  const trpc = useTRPC();
  const channels = useQuery(
    trpc.guild.listChannels.queryOptions({ guildId: props.guildId }),
  );
  return (
    <section aria-labelledby="posting-h" className="grid gap-3">
      <h2 id="posting-h" className={SECTION_HEADING}>
        Posting in
      </h2>
      <SentenceRow
        leading={
          <RowIcon>
            <Hash size={20} />
          </RowIcon>
        }
        sentence={
          <b className="[overflow-wrap:anywhere]">
            {channelLabel(channels.data, competition.channelId)}
          </b>
        }
        detail={
          competition.scheduledUpdatesEnabled
            ? `Standings: ${scheduleIn(competition.updateCronExpression ?? "", competition.scheduleTimezone, browserTimezone())}`
            : "No standings updates"
        }
      />
    </section>
  );
}

/** Cancelling takes two presses: open it, then confirm. */
function CancelCompetition(props: {
  guildId: DiscordGuildId;
  competitionId: CompetitionId;
  title: string;
}) {
  const { guildId, competitionId } = props;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const cancel = useMutation(
    trpc.competition.cancel.mutationOptions({
      meta: analyticsMeta("competition_cancelled"),
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.competition.get.queryKey({ guildId, competitionId }),
        });
        void queryClient.invalidateQueries({
          queryKey: trpc.competition.list.pathKey(),
        });
      },
    }),
  );
  return (
    <Fold
      summary={<span className="text-scout-danger">Cancel competition</span>}
    >
      <p className="m-0 font-semibold [overflow-wrap:anywhere]">
        {props.title} can’t be restarted.
      </p>
      {cancel.error === null ? null : (
        <p role="alert" className="m-0 text-scout-danger">
          {cancel.error.message}
        </p>
      )}
      <Chip
        className="justify-self-start text-scout-danger"
        disabled={cancel.isPending}
        onClick={() => {
          cancel.mutate({ guildId, competitionId });
        }}
      >
        {cancel.isPending ? "Cancelling…" : "Yes, cancel it"}
      </Chip>
    </Fold>
  );
}
