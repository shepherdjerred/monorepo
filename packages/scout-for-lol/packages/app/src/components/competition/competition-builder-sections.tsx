import type { DiscordChannelId } from "@scout-for-lol/data";
import {
  DEFAULT_COMPETITION_CRON,
  DEFAULT_SCHEDULE_TIMEZONE,
} from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@scout-for-lol/design-system/components/card";
import { CompetitionBuilderBasics } from "#src/components/competition/competition-builder-basics.tsx";
import { CompetitionCriteriaFields } from "#src/components/competition/competition-criteria-fields.tsx";
import { CompetitionDatesFields } from "#src/components/competition/competition-dates-fields.tsx";
import {
  fieldErrorMessage,
  FormPendingStatus,
  ServerFormError,
} from "#src/components/semantic-form.tsx";
import {
  initialCompetitionBuilderState,
  type CompetitionBuilderState,
} from "#src/lib/competitions/competition-builder-state.ts";
import type { CompetitionScenario } from "#src/lib/competitions/competition-scenarios.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";

export function buildInitialCompetitionState(options: {
  channelId: DiscordChannelId | "";
  canInvite: boolean;
  canSchedule: boolean;
  initialScenarioId?: string;
}): CompetitionBuilderState {
  const initial = initialCompetitionBuilderState({
    channelId: options.channelId,
    timezone: browserTimezone(),
    canInvite: options.canInvite,
    ...(options.initialScenarioId === undefined
      ? {}
      : { scenarioId: options.initialScenarioId }),
  });
  return options.canSchedule
    ? initial
    : {
        ...initial,
        scheduledUpdates: {
          enabled: false,
          cronExpression: DEFAULT_COMPETITION_CRON,
          timezone: DEFAULT_SCHEDULE_TIMEZONE,
        },
      };
}

type FieldMetaMap = Readonly<
  Record<string, { errors?: unknown[] } | undefined>
>;

function metaError(fieldMeta: FieldMetaMap, key: string): string | undefined {
  return fieldErrorMessage(fieldMeta[key]?.errors ?? []);
}

export function extractBasicsErrors(fieldMeta: FieldMetaMap) {
  return {
    title: metaError(fieldMeta, "title"),
    description: metaError(fieldMeta, "description"),
    channelId: metaError(fieldMeta, "channelId"),
    maxParticipants: metaError(fieldMeta, "maxParticipants"),
    visibility: metaError(fieldMeta, "visibility"),
  };
}

export function extractDatesErrors(fieldMeta: FieldMetaMap) {
  return {
    startDate: metaError(fieldMeta, "dates.startDate"),
    endDate: metaError(fieldMeta, "dates.endDate"),
    seasonId: metaError(fieldMeta, "dates.seasonId"),
  };
}

export function extractCriteriaErrors(fieldMeta: FieldMetaMap) {
  return {
    gameVariant: metaError(fieldMeta, "gameVariant"),
    criteriaType: metaError(fieldMeta, "criteria.criteriaType"),
    queues: metaError(fieldMeta, "criteria.queues"),
    aggregation: metaError(fieldMeta, "criteria.aggregation"),
    championId: metaError(fieldMeta, "criteria.championId"),
    minGames: metaError(fieldMeta, "criteria.minGames"),
  };
}

type BasicsStringField =
  | "title"
  | "description"
  | "channelId"
  | "maxParticipants";

export function applyCompetitionBasicsChanges(
  changes: Partial<CompetitionBuilderState>,
  handlers: {
    setString: (field: BasicsStringField, value: string) => void;
    setVisibility: (value: CompetitionBuilderState["visibility"]) => void;
  },
): void {
  if (typeof changes.title === "string") {
    handlers.setString("title", changes.title);
  }
  if (typeof changes.description === "string") {
    handlers.setString("description", changes.description);
  }
  if (typeof changes.channelId === "string") {
    handlers.setString("channelId", changes.channelId);
  }
  if (typeof changes.maxParticipants === "string") {
    handlers.setString("maxParticipants", changes.maxParticipants);
  }
  if (changes.visibility !== undefined) {
    handlers.setVisibility(changes.visibility);
  }
}

export function BuilderSection(props: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <CardDescription>{props.description}</CardDescription>
      </CardHeader>
      <CardContent>{props.children}</CardContent>
    </Card>
  );
}

export function CompetitionBuilderScenarios(props: {
  starter: CompetitionBuilderState["starter"];
  customized: boolean;
  scenarios: readonly CompetitionScenario[];
  onSelectScenario: (id: string) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Start with a scenario</CardTitle>
        <CardDescription>
          Starters fill the scoring and date window. Every field remains
          editable.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {props.starter === null ? null : (
          <p className="text-sm font-medium text-scout-brand">
            {props.customized
              ? `Customized from ${props.starter.label}`
              : props.starter.label}
          </p>
        )}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {props.scenarios.map((scenario) => (
            <Button
              key={scenario.id}
              type="button"
              variant={
                props.starter?.id === scenario.id ? "secondary" : "outline"
              }
              aria-pressed={props.starter?.id === scenario.id}
              className="h-auto min-h-20 items-start justify-start whitespace-normal p-3 text-left"
              disabled={scenario.value === null}
              title={scenario.unavailableReason}
              onClick={() => {
                props.onSelectScenario(scenario.id);
              }}
            >
              <span className="w-full text-left">
                <span className="block font-medium">{scenario.label}</span>
                <span className="mt-1 block text-xs font-normal text-scout-subtle">
                  {scenario.unavailableReason ?? scenario.description}
                </span>
              </span>
            </Button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export function CompetitionBuilderSetup(props: {
  reviewState: CompetitionBuilderState;
  channels: { id: DiscordChannelId; name: string }[];
  basicsErrors: ReturnType<typeof extractBasicsErrors>;
  datesErrors: ReturnType<typeof extractDatesErrors>;
  criteriaErrors: ReturnType<typeof extractCriteriaErrors>;
  onBasicsChange: (changes: Partial<CompetitionBuilderState>) => void;
  onDatesChange: (dates: CompetitionBuilderState["dates"]) => void;
  onTimezoneChange: (timezone: string) => void;
  onCriteriaChange: (criteria: CompetitionBuilderState["criteria"]) => void;
  onGameVariantChange: (
    gameVariant: CompetitionBuilderState["gameVariant"],
  ) => void;
}) {
  return (
    <BuilderSection
      title="Competition setup"
      description="Configure its identity, date window, game version, queues, and scoring."
    >
      <CompetitionBuilderBasics
        state={props.reviewState}
        channels={props.channels}
        errors={props.basicsErrors}
        onChange={props.onBasicsChange}
      />
      <CompetitionDatesFields
        value={props.reviewState.dates}
        timezone={props.reviewState.analysisTimezone}
        errors={props.datesErrors}
        onChange={props.onDatesChange}
        onTimezoneChange={props.onTimezoneChange}
      />
      <CompetitionCriteriaFields
        value={props.reviewState.criteria}
        gameVariant={props.reviewState.gameVariant}
        errors={props.criteriaErrors}
        onChange={props.onCriteriaChange}
        onGameVariantChange={props.onGameVariantChange}
      />
    </BuilderSection>
  );
}

export function CompetitionBuilderFooter(props: {
  error: string | null;
  pending: boolean;
  hasChannels: boolean;
}) {
  return (
    <>
      <ServerFormError error={props.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="reset" variant="outline" disabled={props.pending}>
          Reset
        </Button>
        <Button type="submit" disabled={props.pending || !props.hasChannels}>
          {props.pending ? "Creating…" : "Create competition"}
        </Button>
      </div>
      <FormPendingStatus pending={props.pending}>
        Creating competition…
      </FormPendingStatus>
    </>
  );
}
