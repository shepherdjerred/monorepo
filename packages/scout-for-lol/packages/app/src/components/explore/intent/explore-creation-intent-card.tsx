import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import type {
  CreationIntentKind,
  CreationIntentOverrides,
  DiscordChannelId,
} from "@scout-for-lol/data";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  ConfirmationOutcomeMessage,
  ExploreConfirmationCard,
} from "#src/components/explore/intent/explore-confirmation-card.tsx";
import { useNow } from "#src/hooks/use-now.ts";
import { track } from "#src/lib/analytics.ts";
import {
  confirmationCardState,
  creationCardHeading,
  creationCardNote,
  creationConfirmedEvent,
  createdEntityLink,
  type CreationIntentCardData,
} from "#src/lib/explore/explore-intent-cards.ts";
import {
  classifyCreationIntentConfirmation,
  type CreationConfirmationOutcome,
} from "#src/lib/intent-confirmation.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/**
 * The card that turns a prepared report, subscription or competition into a
 * real one.
 *
 * The model minted an intent and nothing else. On pending cards the user may
 * adjust key defaults inline (title, channel, schedule, timezone, or whether
 * to enroll all tracked players) before confirming; confirming is a
 * CSRF-protected mutation that merges those edits and re-runs the whole
 * authorization and channel-ownership decision server-side.
 */

export type EditableIntentDefaults = {
  readonly title?: string;
  readonly channelId?: DiscordChannelId;
  readonly cronExpression?: string;
  readonly scheduleTimezone?: string;
  readonly includeAllTrackedPlayers?: boolean;
};

export type EditableChannelOption = {
  readonly id: DiscordChannelId;
  readonly name: string;
};

function CreatedEntityLink(props: { outcome: CreationConfirmationOutcome }) {
  if (props.outcome.status !== "confirmed") return null;
  const link = createdEntityLink(props.outcome.created);
  return (
    <Button asChild size="sm">
      <Link to={link.href}>{link.label} →</Link>
    </Button>
  );
}

function ScheduleOverrideFields(props: {
  readonly idPrefix: string;
  readonly cronExpression?: string | undefined;
  readonly scheduleTimezone?: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<EditableIntentDefaults>) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {props.cronExpression !== undefined && (
        <label
          className="flex flex-col gap-1"
          htmlFor={`${props.idPrefix}-cron`}
        >
          <span className="font-medium text-scout-subtle">Schedule (cron)</span>
          <input
            id={`${props.idPrefix}-cron`}
            type="text"
            disabled={props.disabled}
            value={props.cronExpression}
            onChange={(event) => {
              props.onChange({ cronExpression: event.target.value });
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 font-mono text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          />
        </label>
      )}
      {props.scheduleTimezone !== undefined && (
        <label className="flex flex-col gap-1" htmlFor={`${props.idPrefix}-tz`}>
          <span className="font-medium text-scout-subtle">Timezone</span>
          <input
            id={`${props.idPrefix}-tz`}
            type="text"
            disabled={props.disabled}
            value={props.scheduleTimezone}
            onChange={(event) => {
              props.onChange({ scheduleTimezone: event.target.value });
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          />
        </label>
      )}
    </div>
  );
}

function EditableIntentControls(props: {
  readonly kind: CreationIntentKind;
  readonly values: EditableIntentDefaults;
  readonly channels: readonly EditableChannelOption[];
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<EditableIntentDefaults>) => void;
}) {
  const idPrefix = useId();
  const { kind, values, channels, disabled, onChange } = props;
  const isReport = kind === "report" || kind === "report_update";
  const showTitle =
    values.title !== undefined && (isReport || kind === "competition");
  const showChannel = values.channelId !== undefined && channels.length > 0;
  const showSchedule =
    isReport &&
    (values.cronExpression !== undefined ||
      values.scheduleTimezone !== undefined);
  const showIncludeAll =
    kind === "competition" && values.includeAllTrackedPlayers !== undefined;

  if (!showTitle && !showChannel && !showSchedule && !showIncludeAll) {
    return null;
  }

  return (
    <div
      className="grid gap-2 rounded-md border border-scout-border/70 bg-scout-canvas/60 p-2.5 text-xs"
      aria-label="Adjust before confirming"
    >
      {showTitle && (
        <label className="flex flex-col gap-1" htmlFor={`${idPrefix}-title`}>
          <span className="font-medium text-scout-subtle">Title</span>
          <input
            id={`${idPrefix}-title`}
            type="text"
            maxLength={100}
            disabled={disabled}
            value={values.title}
            onChange={(event) => {
              onChange({ title: event.target.value });
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          />
        </label>
      )}

      {showChannel && (
        <label className="flex flex-col gap-1" htmlFor={`${idPrefix}-channel`}>
          <span className="font-medium text-scout-subtle">Channel</span>
          <select
            id={`${idPrefix}-channel`}
            disabled={disabled}
            value={values.channelId}
            onChange={(event) => {
              const selected = channels.find(
                (channel) => channel.id === event.target.value,
              );
              if (selected !== undefined) {
                onChange({ channelId: selected.id });
              }
            }}
            className="h-8 rounded-md border border-scout-border bg-scout-surface px-2 text-xs text-scout-ink focus:border-scout-primary focus:outline-none"
          >
            {channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                #{channel.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {showSchedule && (
        <ScheduleOverrideFields
          idPrefix={idPrefix}
          cronExpression={values.cronExpression}
          scheduleTimezone={values.scheduleTimezone}
          disabled={disabled}
          onChange={onChange}
        />
      )}

      {showIncludeAll && (
        <label
          className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-scout-ink"
          htmlFor={`${idPrefix}-include-all`}
        >
          <input
            id={`${idPrefix}-include-all`}
            type="checkbox"
            disabled={disabled}
            checked={values.includeAllTrackedPlayers}
            onChange={(event) => {
              onChange({ includeAllTrackedPlayers: event.target.checked });
            }}
            className="size-3.5 rounded border-scout-border"
          />
          <span>Include all tracked players in this server</span>
        </label>
      )}
    </div>
  );
}

export function CreationConfirmationView(props: {
  intent: CreationIntentCardData;
  /**
   * The server's answer, once there is one. Every creation refusal arrives as
   * a result rather than an error, which means the claim committed and the
   * intent is spent — so an answer is final and no retry is offered.
   */
  outcome: CreationConfirmationOutcome | null;
  /** Time left on the intent, for the clock. */
  expiresInMs: number;
  /** The browser clock or the server's own status says it is out of time. */
  expired: boolean;
  confirming: boolean;
  /** A transport or authorization failure, which never consumes the intent. */
  errorMessage: string | null;
  /** Optional inline editable defaults shown while pending. */
  editable?: EditableIntentDefaults;
  channels?: readonly EditableChannelOption[];
  onEdit?: (patch: Partial<EditableIntentDefaults>) => void;
  onConfirm: () => void;
}) {
  const state = confirmationCardState({
    outcome: props.outcome,
    confirming: props.confirming,
    expired: props.expired,
  });
  const note = creationCardNote(state, props.intent.kind);
  const isUpdate =
    props.intent.kind === "report_update" ||
    props.intent.kind === "subscription_update";
  return (
    <ExploreConfirmationCard
      state={state}
      heading={creationCardHeading(props.intent.kind, state)}
      expiresInMs={props.expiresInMs}
      footer={
        <>
          {props.outcome === null ? (
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                disabled={props.confirming || props.expired}
                onClick={props.onConfirm}
              >
                {props.confirming
                  ? isUpdate
                    ? "Updating…"
                    : "Creating…"
                  : "Confirm"}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <ConfirmationOutcomeMessage
                status={props.outcome.status}
                message={props.outcome.message}
              />
              <CreatedEntityLink outcome={props.outcome} />
            </div>
          )}
          {props.errorMessage !== null && (
            <p className="text-sm text-scout-danger">{props.errorMessage}</p>
          )}
        </>
      }
    >
      <p className="whitespace-pre-wrap text-sm">{props.intent.summary}</p>
      {state === "pending" &&
        props.editable !== undefined &&
        props.onEdit !== undefined && (
          <EditableIntentControls
            kind={props.intent.kind}
            values={props.editable}
            channels={props.channels ?? []}
            disabled={props.confirming || props.expired}
            onChange={props.onEdit}
          />
        )}
      {note !== null && <p className="text-xs text-scout-subtle">{note}</p>}
    </ExploreConfirmationCard>
  );
}

/**
 * Report the outcome with bounded properties only.
 *
 * The registry permits `guild_id` and nothing else that identifies anything,
 * so a success carries the server-confirmed guild and a failure carries the
 * refusal's own kind — never the server's message, an entity id, a channel, or
 * an alias.
 */
function trackCreationOutcome(
  kind: CreationIntentKind,
  outcome: CreationConfirmationOutcome,
): void {
  if (outcome.status === "confirmed") {
    track(
      creationConfirmedEvent(
        kind === "report_update" || kind === "subscription_update"
          ? kind
          : outcome.created.entity,
      ),
      {
        guild_id: outcome.created.guildId,
      },
    );
    return;
  }
  track("explore_creation_confirm_failed", { kind, reason: outcome.reason });
}

function createdListPathKey(
  trpc: ReturnType<typeof useTRPC>,
  entity: CreationIntentKind,
): readonly unknown[] {
  switch (entity) {
    case "report":
    case "report_update":
      return trpc.report.list.pathKey();
    case "subscription":
    case "subscription_update":
      return trpc.subscription.list.pathKey();
    case "competition":
      return trpc.competition.list.pathKey();
  }
}

function computeIntentOverrides(
  initial: EditableIntentDefaults | undefined,
  draft: Partial<EditableIntentDefaults>,
): CreationIntentOverrides | undefined {
  if (initial === undefined) return undefined;
  const overrides: CreationIntentOverrides = {};
  if (
    draft.title !== undefined &&
    draft.title.trim().length > 0 &&
    draft.title.trim() !== initial.title
  ) {
    overrides.title = draft.title.trim();
  }
  if (draft.channelId !== undefined && draft.channelId !== initial.channelId) {
    overrides.channelId = draft.channelId;
  }
  if (
    draft.cronExpression !== undefined &&
    draft.cronExpression.trim().length > 0 &&
    draft.cronExpression.trim() !== initial.cronExpression
  ) {
    overrides.cronExpression = draft.cronExpression.trim();
  }
  if (
    draft.scheduleTimezone !== undefined &&
    draft.scheduleTimezone.trim().length > 0 &&
    draft.scheduleTimezone.trim() !== initial.scheduleTimezone
  ) {
    overrides.scheduleTimezone = draft.scheduleTimezone.trim();
  }
  if (
    draft.includeAllTrackedPlayers !== undefined &&
    draft.includeAllTrackedPlayers !== initial.includeAllTrackedPlayers
  ) {
    overrides.includeAllTrackedPlayers = draft.includeAllTrackedPlayers;
  }
  return Object.keys(overrides).length === 0 ? undefined : overrides;
}

/** How often a still-pending card checks whether it was confirmed elsewhere. */
const PENDING_STATUS_POLL_MS = 15_000;

export function ExploreCreationIntentCard(props: {
  intent: CreationIntentCardData;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const nowMs = useNow();
  const [outcome, setOutcome] = useState<CreationConfirmationOutcome | null>(
    null,
  );
  const [draft, setDraft] = useState<Partial<EditableIntentDefaults>>({});
  const mutation = useMutation(
    trpc.explore.confirmCreationIntent.mutationOptions(),
  );
  const persisted = useQuery({
    ...trpc.explore.creationIntentStatus.queryOptions({
      intentId: props.intent.intentId,
    }),
    // A card can be confirmed somewhere else — the Discord button, a voice
    // DM, another tab — so a pending one keeps asking, and every card asks
    // again when the page regains focus.
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      query.state.data?.state === "pending" ? PENDING_STATUS_POLL_MS : false,
  });
  const expiresInMs = new Date(props.intent.expiresAt).getTime() - nowMs;
  const expired = expiresInMs <= 0 || persisted.data?.state === "expired";
  const displayedOutcome =
    outcome ?? replayedCreationOutcome(props.intent.kind, persisted.data);
  const isPending =
    displayedOutcome === null &&
    !expired &&
    persisted.data?.state === "pending";
  const channelsQuery = useQuery({
    ...trpc.guild.listChannels.queryOptions({ guildId: props.intent.guildId }),
    enabled: isPending && persisted.data?.editable.channelId !== undefined,
  });
  const initialEditable: EditableIntentDefaults | undefined =
    persisted.data?.editable;
  const mergedEditable: EditableIntentDefaults | undefined =
    initialEditable === undefined
      ? undefined
      : { ...initialEditable, ...draft };

  function confirm(): void {
    const overrides = computeIntentOverrides(initialEditable, draft);
    mutation.mutate(
      {
        intentId: props.intent.intentId,
        ...(overrides === undefined ? {} : { overrides }),
      },
      {
        onSuccess: (result) => {
          const classified = classifyCreationIntentConfirmation(
            props.intent.kind,
            result,
          );
          setOutcome(classified);
          trackCreationOutcome(props.intent.kind, classified);
          if (classified.status === "confirmed") {
            void queryClient.invalidateQueries({
              queryKey: createdListPathKey(trpc, classified.created.entity),
            });
          }
          void queryClient.invalidateQueries({
            queryKey: trpc.explore.creationIntentStatus.queryKey({
              intentId: props.intent.intentId,
            }),
          });
        },
        onError: () => {
          track("explore_creation_confirm_failed", {
            kind: props.intent.kind,
            reason: "error",
          });
        },
      },
    );
  }

  return (
    <CreationConfirmationView
      intent={props.intent}
      outcome={displayedOutcome}
      expiresInMs={expiresInMs}
      expired={expired}
      confirming={mutation.isPending}
      errorMessage={mutation.error?.message ?? persisted.error?.message ?? null}
      {...(mergedEditable === undefined ? {} : { editable: mergedEditable })}
      channels={channelsQuery.data ?? []}
      onEdit={(patch) => {
        setDraft((current) => ({ ...current, ...patch }));
      }}
      onConfirm={confirm}
    />
  );
}

/**
 * The answer a previous confirmation already recorded, so reloading the
 * conversation shows what happened rather than a live-looking button.
 *
 * An intent that merely ran out of time is not an answer: it is reported
 * through the card's `expired` state instead, so an untouched confirmation
 * never reads as something that was attempted and refused.
 */
function replayedCreationOutcome(
  kind: CreationIntentKind,
  status:
    | { state: "consumed" | "expired" | "pending"; result: unknown }
    | undefined,
): CreationConfirmationOutcome | null {
  if (status?.state !== "consumed") return null;
  return classifyCreationIntentConfirmation(kind, {
    kind: "already_consumed",
    result: status.result,
  });
}
