import {
  type DiscordGuildId,
  type CompetitionId,
  type CompetitionStatus,
  type CompetitionAnalysisPreset,
  type CompetitionCriteria,
  type VisualizationSnapshot,
  RankSchema,
  rankToString,
  QueueTypeSchema,
  queueTypeToDisplayString,
} from "@scout-for-lol/data";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { competitionAnalysisDateInput } from "#src/lib/competitions/competition-analysis-date.ts";
import { formatDate } from "#src/lib/format/format.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import { ChartImage } from "#src/components/scoutql/chart-image.tsx";
import { Section } from "#src/components/chrome/section.tsx";
import {
  Field,
  FormActions,
  Input,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { InteractiveVisualization } from "#src/components/scoutql/interactive-visualization.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scout-for-lol/design-system/components/table";
import {
  focusFirstInvalid,
  FormPendingStatus,
  handleFormSubmit,
  ServerFormError,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { CompetitionAnalysisTimezoneFormSchema } from "#src/lib/form-schemas.ts";

function formatScore(score: unknown): string {
  const rankResult = RankSchema.safeParse(score);
  if (rankResult.success) {
    return rankToString(rankResult.data);
  }
  if (typeof score === "number") {
    return Number.isInteger(score) ? score.toString() : score.toFixed(2);
  }
  return String(score);
}

function formatOfficialScore(
  score: unknown,
  criteria: CompetitionCriteria,
  metadata: Record<string, unknown> | undefined,
): string {
  const winningQueue = metadata?.["winningQueue"];
  const parsedQueue = QueueTypeSchema.safeParse(winningQueue);
  const queueSuffix = parsedQueue.success
    ? ` · ${queueTypeToDisplayString(parsedQueue.data)}`
    : "";

  if (criteria.type === "HIGHEST_RANK") {
    return typeof score === "number" && criteria.aggregation === "SUM"
      ? `${score.toString()} combined ladder points`
      : `${formatScore(score)}${queueSuffix}`;
  }
  if (typeof score === "number" && criteria.type === "MOST_RANK_CLIMB") {
    return criteria.aggregation === "SUM"
      ? `${score.toString()} combined LP`
      : `${score.toString()} LP${queueSuffix}`;
  }
  return formatScore(score);
}

export function CompetitionLeaderboardPanel(props: {
  guildId: DiscordGuildId;
  competitionId: CompetitionId;
  status: CompetitionStatus;
  startDate: Date | string | null;
  endDate: Date | string | null;
  analysisTimezone: string;
  criteria: CompetitionCriteria;
}) {
  const { guildId, competitionId, status } = props;
  const trpc = useTRPC();
  const { perms } = usePermissions(guildId);
  const queryClient = useQueryClient();
  const [chartBust, setChartBust] = useState(0);
  const [mode, setMode] = useState<"official" | "selected_period">("official");
  const [preset, setPreset] =
    useState<CompetitionAnalysisPreset>("criterion_score");
  const [startDate, setStartDate] = useState(
    competitionAnalysisDateInput(props.startDate, props.analysisTimezone),
  );
  const [endDate, setEndDate] = useState(
    competitionAnalysisDateInput(props.endDate, props.analysisTimezone),
  );

  const leaderboardKey = trpc.competition.leaderboard.queryKey({
    guildId,
    competitionId,
  });
  const leaderboardQuery = useQuery(
    trpc.competition.leaderboard.queryOptions(
      { guildId, competitionId },
      { enabled: status !== "DRAFT" },
    ),
  );
  const analysisQuery = useQuery(
    trpc.competition.analysis.queryOptions(
      {
        guildId,
        competitionId,
        mode,
        preset,
        ...(startDate === "" ? {} : { startDate }),
        ...(endDate === "" ? {} : { endDate }),
      },
      { enabled: status !== "DRAFT" },
    ),
  );
  const timezoneMutation = useMutation(
    trpc.competition.setAnalysisTimezone.mutationOptions({
      onSuccess: () => {
        void analysisQuery.refetch();
      },
    }),
  );
  const refreshMutation = useMutation(
    trpc.competition.refreshLeaderboard.mutationOptions({
      meta: analyticsMeta("competition_leaderboard_refreshed"),
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: leaderboardKey });
        void analysisQuery.refetch();
        setChartBust((prev) => prev + 1);
      },
    }),
  );

  const refreshButton =
    status === "ACTIVE" && perms.can("competitions", "refresh") ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={refreshMutation.isPending}
        onClick={() => {
          refreshMutation.mutate({ guildId, competitionId });
        }}
      >
        {refreshMutation.isPending ? "Refreshing…" : "Refresh standings"}
      </Button>
    ) : undefined;

  const leaderboard = leaderboardQuery.data;
  const chartSrc = `/api/competition/${competitionId.toString()}/leaderboard.png?t=${chartBust.toString()}`;

  return (
    <Section title="Standings" action={refreshButton}>
      <div className="space-y-3 p-3">
        <AnalysisControls
          mode={mode}
          preset={preset}
          startDate={startDate}
          endDate={endDate}
          timezone={props.analysisTimezone}
          canSaveTimezone={perms.can("competitions", "update")}
          isSavingTimezone={timezoneMutation.isPending}
          timezoneError={timezoneMutation.error?.message ?? null}
          onModeChange={setMode}
          onPresetChange={setPreset}
          onStartDateChange={setStartDate}
          onEndDateChange={setEndDate}
          onSaveTimezone={(timezone) => {
            timezoneMutation.mutate({ guildId, competitionId, timezone });
          }}
        />
        <StandingsStatus
          status={status}
          isLoading={leaderboardQuery.isLoading}
          isEmpty={leaderboardQuery.data === null}
          analysisError={analysisQuery.error?.message}
          refreshError={refreshMutation.error?.message}
        />
        <OfficialStandings
          visible={mode === "official" && preset === "criterion_score"}
          leaderboard={leaderboard}
          chartSrc={chartSrc}
          criteria={props.criteria}
        />
        <PeriodAnalysis
          visible={mode === "selected_period" || preset !== "criterion_score"}
          analysis={analysisQuery.data}
        />
      </div>
    </Section>
  );
}

type StandingsEntry = {
  playerId: number;
  playerName: string;
  rank: number;
  score: unknown;
  metadata?: Record<string, unknown>;
};

function AnalysisControls(props: {
  mode: "official" | "selected_period";
  preset: CompetitionAnalysisPreset;
  startDate: string;
  endDate: string;
  timezone: string;
  canSaveTimezone: boolean;
  isSavingTimezone: boolean;
  timezoneError: string | null;
  onModeChange: (mode: "official" | "selected_period") => void;
  onPresetChange: (preset: CompetitionAnalysisPreset) => void;
  onStartDateChange: (value: string) => void;
  onEndDateChange: (value: string) => void;
  onSaveTimezone: (timezone: string) => void;
}) {
  const formElement = useRef<HTMLFormElement>(null);
  const form = useScoutForm({
    defaultValues: { timezone: props.timezone },
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: CompetitionAnalysisTimezoneFormSchema },
    onSubmit: ({ value }) => {
      const parsed = CompetitionAnalysisTimezoneFormSchema.safeParse(value);
      if (!parsed.success) return;
      props.onSaveTimezone(parsed.data.timezone);
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });

  useEffect(() => {
    form.reset({ timezone: props.timezone });
  }, [form, props.timezone]);

  return (
    <form.AppForm>
      <form
        ref={formElement}
        className="space-y-3"
        aria-busy={props.isSavingTimezone}
        onSubmit={(event) => {
          handleFormSubmit(event, () => form.handleSubmit());
        }}
      >
        <fieldset className="flex flex-wrap gap-3 border-0 p-0">
          <legend className="mb-2 w-full text-sm font-medium">
            Analysis period
          </legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              className="size-6"
              name="analysis-mode"
              value="official"
              checked={props.mode === "official"}
              onChange={() => {
                props.onModeChange("official");
              }}
            />
            Official
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              className="size-6"
              name="analysis-mode"
              value="selected_period"
              checked={props.mode === "selected_period"}
              onChange={() => {
                props.onModeChange("selected_period");
              }}
            />
            Selected period
          </label>
        </fieldset>
        <Field>
          <Label htmlFor="competition-analysis-preset">Visualization</Label>
          <select
            id="competition-analysis-preset"
            name="analysis-preset"
            className="scout-control"
            value={props.preset}
            onChange={(event) => {
              props.onPresetChange(parsePreset(event.target.value));
            }}
          >
            <option value="criterion_score">Criterion score</option>
            <option value="rank_position">Rank position</option>
            <option value="games_wins">Games and wins</option>
            <option value="performance">Win rate and KDA</option>
            <option value="champion_queue_composition">
              Queue composition
            </option>
          </select>
        </Field>
        {props.mode === "selected_period" && (
          <div className="grid gap-2 sm:grid-cols-2">
            <Field>
              <Label htmlFor="competition-analysis-start">Start date</Label>
              <Input
                id="competition-analysis-start"
                name="analysis-start-date"
                type="date"
                value={props.startDate}
                onChange={(event) => {
                  props.onStartDateChange(event.target.value);
                }}
              />
            </Field>
            <Field>
              <Label htmlFor="competition-analysis-end">End date</Label>
              <Input
                id="competition-analysis-end"
                name="analysis-end-date"
                type="date"
                value={props.endDate}
                onChange={(event) => {
                  props.onEndDateChange(event.target.value);
                }}
              />
            </Field>
          </div>
        )}
        <FormActions>
          <form.AppField name="timezone">
            {(field) => (
              <field.TextField
                id="competition-analysis-timezone"
                label="Analysis timezone"
                autoComplete="off"
                readOnly={!props.canSaveTimezone}
                required
              />
            )}
          </form.AppField>
          {props.canSaveTimezone && (
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={props.isSavingTimezone}
            >
              {props.isSavingTimezone ? "Saving…" : "Save timezone"}
            </Button>
          )}
        </FormActions>
        <FormPendingStatus pending={props.isSavingTimezone}>
          Saving analysis timezone…
        </FormPendingStatus>
        <ServerFormError error={props.timezoneError} />
      </form>
    </form.AppForm>
  );
}

function StandingsStatus(props: {
  status: CompetitionStatus;
  isLoading: boolean;
  isEmpty: boolean;
  analysisError: string | undefined;
  refreshError: string | undefined;
}) {
  return (
    <>
      {props.analysisError !== undefined && (
        <p className="text-sm text-scout-danger">{props.analysisError}</p>
      )}
      {props.refreshError !== undefined && (
        <p className="text-sm text-scout-danger">{props.refreshError}</p>
      )}
      {props.status === "DRAFT" && (
        <p className="text-sm text-scout-subtle">
          Standings appear once the competition starts.
        </p>
      )}
      {props.status !== "DRAFT" && props.isLoading && (
        <p className="text-sm text-scout-subtle">Loading standings…</p>
      )}
      {props.status !== "DRAFT" && props.isEmpty && (
        <p className="text-sm text-scout-subtle">
          No standings computed yet.
          {props.status === "ACTIVE"
            ? " Click “Refresh standings” to generate them."
            : ""}
        </p>
      )}
    </>
  );
}

function StandingsTable(props: {
  entries: StandingsEntry[];
  scoreFormatter?: (entry: StandingsEntry) => string;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-12">#</TableHead>
          <TableHead>Player</TableHead>
          <TableHead>Score</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.entries.map((entry) => (
          <TableRow key={entry.playerId}>
            <TableCell>{entry.rank}</TableCell>
            <TableCell className="font-medium">{entry.playerName}</TableCell>
            <TableCell>
              {props.scoreFormatter?.(entry) ?? formatScore(entry.score)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function OfficialStandings(props: {
  visible: boolean;
  leaderboard:
    | { calculatedAt: Date | string; entries: StandingsEntry[] }
    | null
    | undefined;
  chartSrc: string;
  criteria: CompetitionCriteria;
}) {
  if (!props.visible || props.leaderboard?.entries.length === 0) return null;
  if (props.leaderboard === null || props.leaderboard === undefined)
    return null;
  return (
    <>
      <p className="text-xs text-scout-subtle">
        Updated {formatDate(props.leaderboard.calculatedAt)}
      </p>
      <StandingsTable
        entries={props.leaderboard.entries}
        scoreFormatter={(entry) =>
          formatOfficialScore(entry.score, props.criteria, entry.metadata)
        }
      />
      <ChartImage src={props.chartSrc} alt="Leaderboard chart" />
    </>
  );
}

function PeriodAnalysis(props: {
  visible: boolean;
  analysis:
    | {
        standings: StandingsEntry[];
        visualization: VisualizationSnapshot | null;
        rowsScanned: number;
      }
    | undefined;
}) {
  if (!props.visible || props.analysis === undefined) return null;
  return (
    <>
      {props.analysis.standings.length > 0 && (
        <StandingsTable entries={props.analysis.standings} />
      )}
      {props.analysis.visualization !== null && (
        <InteractiveVisualization snapshot={props.analysis.visualization} />
      )}
      <p className="text-xs text-scout-subtle">
        {props.analysis.rowsScanned.toLocaleString()} analysis rows scanned
      </p>
    </>
  );
}

function parsePreset(value: string): CompetitionAnalysisPreset {
  if (
    value === "criterion_score" ||
    value === "rank_position" ||
    value === "games_wins" ||
    value === "performance" ||
    value === "champion_queue_composition"
  ) {
    return value;
  }
  throw new Error(`Unknown competition analysis preset ${value}.`);
}
