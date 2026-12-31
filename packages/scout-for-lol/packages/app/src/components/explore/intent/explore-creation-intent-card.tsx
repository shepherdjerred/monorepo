import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreationIntentKind } from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  IntentFactList,
  IntentMessage,
  IntentPanel,
} from "#src/components/explore/intent/explore-intent-panel.tsx";
import {
  EditableIntentControls,
  hasEditableControls,
  type EditableChannelOption,
} from "#src/components/explore/intent/explore-creation-editable-controls.tsx";
import { useNow } from "#src/hooks/use-now.ts";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { track } from "#src/lib/analytics.ts";
import {
  CREATION_NAME,
  CREATION_WORDS,
  computeIntentOverrides,
  confirmationCardState,
  creationConfirmedEvent,
  creationStatus,
  createdEntityLink,
  type CreationIntentCardData,
  type EditableIntentDefaults,
} from "#src/lib/explore/explore-intent-cards.ts";
import {
  factsNeedSummary,
  intentFactRows,
  intentTitle,
  type IntentFacts,
  type IntentNames,
} from "#src/lib/explore/explore-intent-facts.ts";
import {
  classifyCreationIntentConfirmation,
  type CreatedEntity,
  type CreationConfirmationOutcome,
} from "#src/lib/intent-confirmation.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/**
 * The card that turns a prepared report, subscription or competition into a
 * real one.
 *
 * The model minted an intent and nothing else. The reader may change a few
 * defaults first; confirming is a CSRF-protected mutation that merges those
 * edits and re-runs the whole authorization and channel-ownership decision
 * server-side.
 */
export type CreationDetails = {
  readonly facts: IntentFacts;
  /** The editable defaults, with the reader's changes applied. */
  readonly values: EditableIntentDefaults;
};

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
  /** What the server says it would do; absent until that arrives. */
  details?: CreationDetails | undefined;
  server?: string | undefined;
  channels?: readonly EditableChannelOption[];
  /** The names in the rows are still on their way. */
  namesLoading?: boolean;
  onEdit?: (patch: Partial<EditableIntentDefaults>) => void;
  onConfirm: () => void;
}) {
  const { details, intent, outcome, channels = [] } = props;
  const state = confirmationCardState({
    outcome,
    confirming: props.confirming,
    expired: props.expired,
  });
  const names: IntentNames = {
    server: props.server,
    channel: (id) => channels.find((channel) => channel.id === id)?.name,
  };
  const showSummary =
    details === undefined ||
    (props.namesLoading !== true &&
      factsNeedSummary(details.facts, details.values, names));
  return (
    <IntentPanel
      state={state}
      title={
        details === undefined
          ? CREATION_NAME[intent.kind]
          : intentTitle(details.facts, details.values)
      }
      status={creationStatus(intent.kind, state)}
      expiresInMs={props.expiresInMs}
    >
      {showSummary && (
        <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">
          {intent.summary}
        </p>
      )}
      {details !== undefined && (
        <IntentFactList
          rows={intentFactRows(details.facts, details.values, names)}
        />
      )}
      {(state === "pending" || state === "confirming") && (
        <CreationActions
          kind={intent.kind}
          values={details?.values}
          channels={channels}
          confirming={props.confirming}
          onEdit={props.onEdit}
          onConfirm={props.onConfirm}
        />
      )}
      {outcome !== null && <CreationOutcome outcome={outcome} />}
      {props.errorMessage !== null && (
        <IntentMessage failed>{props.errorMessage}</IntentMessage>
      )}
    </IntentPanel>
  );
}

function CreationActions(props: {
  readonly kind: CreationIntentKind;
  readonly values: EditableIntentDefaults | undefined;
  readonly channels: readonly EditableChannelOption[];
  readonly confirming: boolean;
  readonly onEdit:
    | ((patch: Partial<EditableIntentDefaults>) => void)
    | undefined;
  readonly onConfirm: () => void;
}) {
  const { kind, values, channels, confirming, onEdit } = props;
  const [changing, setChanging] = useState(false);
  const controlsId = useId();
  const editable =
    onEdit !== undefined &&
    values !== undefined &&
    hasEditableControls(kind, values, channels);
  return (
    <>
      {editable && changing && (
        <EditableIntentControls
          id={controlsId}
          kind={kind}
          values={values}
          channels={channels}
          disabled={confirming}
          onChange={onEdit}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Chip variant="go" disabled={confirming} onClick={props.onConfirm}>
          {confirming
            ? CREATION_WORDS[kind].confirming
            : CREATION_WORDS[kind].confirm}
        </Chip>
        {editable && (
          <Chip
            variant="ghost"
            disabled={confirming}
            aria-expanded={changing}
            aria-controls={changing ? controlsId : undefined}
            onClick={() => {
              setChanging((current) => !current);
            }}
          >
            Change
          </Chip>
        )}
      </div>
    </>
  );
}

function CreationOutcome(props: {
  readonly outcome: CreationConfirmationOutcome;
}) {
  const { outcome } = props;
  if (outcome.status === "failed") {
    return <IntentMessage failed>{outcome.message}</IntentMessage>;
  }
  return (
    <>
      <IntentMessage>{outcome.message}</IntentMessage>
      <CreatedLink created={outcome.created} />
    </>
  );
}

function CreatedLink(props: { readonly created: CreatedEntity }) {
  const link = createdEntityLink(props.created);
  return <Chip {...useSpaLink(link.href)}>{link.label}</Chip>;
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

/** How often a still-pending card checks whether it was confirmed elsewhere. */
const PENDING_STATUS_POLL_MS = 15_000;

type PersistedCreationStatus = {
  state: "consumed" | "expired" | "pending";
  result: unknown;
  editable: EditableIntentDefaults;
  facts: IntentFacts;
};

function deriveCreationCardState(input: {
  intent: CreationIntentCardData;
  nowMs: number;
  outcome: CreationConfirmationOutcome | null;
  persistedData: PersistedCreationStatus | undefined;
  mutationErrorMessage: string | undefined;
  persistedErrorMessage: string | undefined;
  draft: Partial<EditableIntentDefaults>;
}) {
  const expiresInMs = new Date(input.intent.expiresAt).getTime() - input.nowMs;
  const expired = expiresInMs <= 0 || input.persistedData?.state === "expired";
  const displayedOutcome =
    input.outcome ??
    replayedCreationOutcome(input.intent.kind, input.persistedData);
  const persisted = input.persistedData;
  return {
    expiresInMs,
    expired,
    displayedOutcome,
    initialEditable: persisted?.editable,
    details:
      persisted === undefined
        ? undefined
        : {
            facts: persisted.facts,
            values: { ...persisted.editable, ...input.draft },
          },
    errorMessage:
      input.mutationErrorMessage ?? input.persistedErrorMessage ?? null,
  };
}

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
  const card = deriveCreationCardState({
    intent: props.intent,
    nowMs,
    outcome,
    persistedData: persisted.data,
    mutationErrorMessage: mutation.error?.message,
    persistedErrorMessage: persisted.error?.message,
    draft,
  });
  const channelsQuery = useQuery({
    ...trpc.guild.listChannels.queryOptions({ guildId: props.intent.guildId }),
    enabled: card.initialEditable?.channelId !== undefined,
  });
  const guildsQuery = useQuery(trpc.guild.listManageable.queryOptions());

  function confirm(): void {
    const overrides = computeIntentOverrides(card.initialEditable, draft);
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
      outcome={card.displayedOutcome}
      expiresInMs={card.expiresInMs}
      expired={card.expired}
      confirming={mutation.isPending}
      errorMessage={card.errorMessage}
      details={card.details}
      server={
        guildsQuery.data?.find((guild) => guild.id === props.intent.guildId)
          ?.name
      }
      channels={channelsQuery.data ?? []}
      namesLoading={channelsQuery.isLoading || guildsQuery.isLoading}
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
