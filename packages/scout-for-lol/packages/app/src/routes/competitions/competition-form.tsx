import { useRouteGuildId } from "#src/lib/routes/route-params.ts";
import {
  type DiscordGuildId,
  type DiscordChannelId,
  CompetitionIdSchema,
} from "@scout-for-lol/data";
import { Loaded } from "@shepherdjerred/loaded";
import { useMemo, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-form";
import { Link, useHref, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { FormActions } from "@scout-for-lol/design-system/components/forms/field";
import { channelAvailabilityForQuery } from "#src/components/channel-select-support.tsx";
import {
  editRecordNeedsLoad,
  EditRecordQueryState,
  EditRecordRefreshWarning,
  invalidEditRecordRoute,
  recordSubmitLabel,
} from "#src/components/edit-record-query-state.tsx";
import { CompetitionBuilder } from "#src/components/competition/competition-builder.tsx";
import { CompetitionExploreAsk } from "#src/components/competition/competition-explore-ask.tsx";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { CompetitionFormFields } from "#src/components/competition/competition-form-fields.tsx";
import { competitionFormOptions } from "#src/lib/competitions/competition-form-defaults.ts";
import {
  focusFirstInvalid,
  FormPendingStatus,
  handleFormReset,
  handleFormSubmit,
  ServerFormError,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import {
  UnsavedFormDialog,
  useUnsavedForm,
} from "#src/hooks/use-unsaved-form.tsx";
import { analyticsMeta } from "#src/lib/analytics.ts";
import {
  changedScoring,
  validateForm,
} from "#src/lib/competitions/competition-form-state.ts";
import { existingToFormState } from "#src/lib/competitions/existing-form-state.ts";
import { lockedSummary } from "#src/lib/competitions/locked-summary.ts";
import { CompetitionFormValueSchema } from "#src/lib/form-schemas.ts";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";

export function CompetitionForm() {
  const { competitionId: idParam } = useParams();
  const guildId = useRouteGuildId();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const safeGuildId = guildId ?? "";

  const idResult =
    idParam === undefined
      ? null
      : CompetitionIdSchema.safeParse(Number(idParam));
  const isEdit = idResult !== null;
  const competitionId =
    idResult?.success === true ? idResult.data : CompetitionIdSchema.parse(1);

  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId: safeGuildId },
      { enabled: guildId !== undefined },
    ),
  );
  const existingQuery = useQuery(
    trpc.competition.get.queryOptions(
      { guildId: safeGuildId, competitionId },
      { enabled: guildId !== undefined && idResult?.success === true },
    ),
  );
  const existing = existingQuery.data;

  const invalidRoute = invalidEditRecordRoute(
    guildId,
    isEdit,
    idResult?.success === true,
  );
  const isEditWaitingForData = editRecordNeedsLoad(
    isEdit,
    existing?.id,
    competitionId,
    existing?.id ?? null,
  );

  if (invalidRoute || guildId === undefined) {
    return (
      <p className="text-sm text-scout-danger">Invalid competition route.</p>
    );
  }

  if (isEditWaitingForData) {
    return (
      <EditRecordQueryState
        recordName="competition"
        listHref={`/g/${safeGuildId}/competitions`}
        error={existingQuery.error}
        onRetry={() => {
          void existingQuery.refetch();
        }}
      />
    );
  }

  if (isEdit && existing !== undefined) {
    return (
      <CompetitionEditForm
        key={existing.id}
        guildId={guildId}
        competitionId={competitionId}
        existing={existing}
        existingError={existingQuery.error}
        onRetryExisting={() => {
          void existingQuery.refetch();
        }}
        channels={channelsQuery.data}
        channelAvailability={channelAvailabilityForQuery(channelsQuery)}
        onRetryChannels={() => {
          void channelsQuery.refetch();
        }}
      />
    );
  }

  return (
    <CompetitionCreatePage
      guildId={guildId}
      channels={Loaded.fromQuery(channelsQuery, ["listChannels"])}
      onRetryDependencies={() => {
        void channelsQuery.refetch();
      }}
      onCreated={(createdId) => {
        void queryClient.invalidateQueries({
          queryKey: trpc.competition.list.pathKey(),
        });
        void navigate(`/g/${safeGuildId}/competitions/${createdId.toString()}`);
      }}
    />
  );
}

type ExistingCompetition = RouterOutputs["competition"]["get"];

export function CompetitionEditForm(props: {
  guildId: DiscordGuildId;
  competitionId: ReturnType<typeof CompetitionIdSchema.parse>;
  existing: ExistingCompetition;
  existingError: { message: string } | null;
  onRetryExisting: () => void;
  channels: { id: DiscordChannelId; name: string }[] | undefined;
  channelAvailability: ReturnType<typeof channelAvailabilityForQuery>;
  onRetryChannels: () => void;
}) {
  const { guildId, competitionId, existing } = props;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const formElement = useRef<HTMLFormElement>(null);
  const allowNavigation = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const formDefaults = useMemo(() => existingToFormState(existing), [existing]);
  const isDraft = existing.status === "DRAFT";
  const [openedAt] = useState(() => Date.now());

  const editMutation = useMutation(
    trpc.competition.edit.mutationOptions({
      meta: analyticsMeta("competition_edited"),
      onSuccess: () => {
        allowNavigation.current = true;
        void queryClient.invalidateQueries({
          queryKey: trpc.competition.list.pathKey(),
        });
        void navigate(`/g/${guildId}/competitions/${competitionId.toString()}`);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

  const pending = editMutation.isPending;
  const form = useScoutForm({
    ...competitionFormOptions,
    defaultValues: formDefaults,
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: CompetitionFormValueSchema },
    onSubmit: ({ value }) => {
      setError(null);
      const parsed = CompetitionFormValueSchema.parse(value);
      const validated = validateForm(parsed);
      if (!validated.ok) throw new Error(validated.message);
      const { maxParticipants, criteria, dates } = validated;
      // Only the edit route renders this form; creation is the builder's.
      const changed = changedScoring(formDefaults, value);
      editMutation.mutate({
        guildId,
        competitionId,
        title: parsed.title,
        description: parsed.description,
        channelId: parsed.channelId,
        visibility: parsed.visibility,
        maxParticipants,
        analysisTimezone: parsed.analysisTimezone,
        ...(isDraft && changed.dates ? { dates } : {}),
        ...(isDraft && changed.criteria ? { criteria } : {}),
        ...(isDraft && changed.gameVariant
          ? { gameVariant: parsed.gameVariant }
          : {}),
      });
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });
  const isDirty = useSelector(form.store, (state) => state.isDirty);
  const state = useSelector(form.store, (formState) => formState.values);
  const canSubmit =
    props.channels?.some((channel) => channel.id === state.channelId) === true;
  const blocker = useUnsavedForm(isDirty && !allowNavigation.current, pending);

  return (
    <form.AppForm>
      <div className={NARROW_COLUMN}>
        <CompetitionTitle guildId={guildId} title="Edit competition" />
        <Panel asChild>
          <form
            ref={formElement}
            className="scout-friendly grid gap-6"
            aria-busy={pending}
            onSubmit={(event) => {
              handleFormSubmit(event, () => form.handleSubmit());
            }}
            onReset={(event) => {
              handleFormReset(event, () => {
                form.reset();
              });
              setError(null);
            }}
          >
            <fieldset
              disabled={pending}
              className="m-0 min-w-0 space-y-4 border-0 p-0"
            >
              <CompetitionFormFields
                form={form}
                locked={!isDraft}
                lockedSummary={lockedSummary(existing, openedAt)}
                channels={props.channels}
                channelAvailability={props.channelAvailability}
                onRetryChannels={props.onRetryChannels}
              />
            </fieldset>
            <EditRecordRefreshWarning
              recordName="competition"
              error={props.existingError}
              hasSavedRecord={true}
              onRetry={props.onRetryExisting}
            />
            <ServerFormError error={error} />
            <FormActions>
              <Link
                to={`/g/${guildId}/competitions`}
                className={chipVariants({ variant: "ghost" })}
              >
                Cancel
              </Link>
              <Chip type="reset" variant="ghost" disabled={pending}>
                Reset
              </Chip>
              <Chip type="submit" variant="go" disabled={pending || !canSubmit}>
                {recordSubmitLabel(pending, true)}
              </Chip>
            </FormActions>
            <FormPendingStatus pending={pending}>
              Saving competition…
            </FormPendingStatus>
          </form>
        </Panel>
        <UnsavedFormDialog blocker={blocker} />
      </div>
    </form.AppForm>
  );
}

/** As wide as New report. One max-width: two on an element fight by CSS order. */
const NARROW_COLUMN =
  "mx-auto grid w-full min-w-0 max-w-[784px] gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14";

function CompetitionTitle(props: { guildId: DiscordGuildId; title: string }) {
  const listPath = `/g/${props.guildId}/competitions`;
  const listHref = useHref(listPath);
  const navigate = useNavigate();
  return (
    <PageTitle
      title={props.title}
      back={{
        label: "Competitions",
        href: listHref,
        onClick: (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          void navigate(listPath);
        },
      }}
    />
  );
}

export function CompetitionCreatePage(props: {
  guildId: DiscordGuildId;
  /**
   * One value in place of `channels` / `channelsLoading` / `channelsError`.
   * Those three could disagree, and the page resolved the disagreement by
   * checking loading first, so a channel list that failed while another
   * dependency was still loading reported "Loading builder…" indefinitely.
   */
  channels: Loaded<{ id: DiscordChannelId; name: string }[]>;
  onRetryDependencies: () => void;
  onCreated: (competitionId: number) => void;
}) {
  const channels = props.channels;
  if (channels.status === "loading") return <FriendlyPageLoading rows={4} />;
  if (channels.status === "error") {
    return (
      <FriendlyPageUnavailable
        id="new-competition-h"
        title="New competition"
        lead={Loaded.messageOf(channels.errors[0].error)}
        onRetry={props.onRetryDependencies}
      />
    );
  }

  if (channels.data.length === 0) {
    return (
      <FriendlyPageUnavailable
        id="new-competition-h"
        title="New competition"
        lead="Scout can’t post in any channel here."
        onRetry={props.onRetryDependencies}
      />
    );
  }

  return (
    <div className={NARROW_COLUMN}>
      <CompetitionTitle guildId={props.guildId} title="New competition" />
      <CompetitionBuilder
        guildId={props.guildId}
        channels={channels.data}
        onCreated={props.onCreated}
      />
      <CompetitionExploreAsk />
    </div>
  );
}
