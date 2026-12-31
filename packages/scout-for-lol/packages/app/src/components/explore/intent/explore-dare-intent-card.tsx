import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Disclosure } from "#src/components/explore/explore-disclosure.tsx";
import {
  IntentFactList,
  IntentMessage,
  IntentPanel,
} from "#src/components/explore/intent/explore-intent-panel.tsx";
import { ScoutQlCode } from "#src/components/scoutql/scoutql-code.tsx";
import { useNow } from "#src/hooks/use-now.ts";
import {
  confirmationCardState,
  type ConfirmationCardState,
  type DareDraftCardData,
  type DareIntentCardData,
} from "#src/lib/explore/explore-intent-cards.ts";
import type { FactRow } from "#src/lib/explore/explore-intent-facts.ts";
import {
  classifyDareIntentConfirmation,
  type IntentConfirmationOutcome,
} from "#src/lib/intent-confirmation.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/**
 * The Dares half of the Explore cards. A draft stakes nothing until someone
 * funds it, so it has no button; an action does, and wears the same panel.
 */

function DareTerms(props: {
  readonly plainLanguage: string | undefined;
  readonly proof: string | undefined;
  readonly rows: readonly FactRow[];
  readonly query: string | undefined;
  readonly binding: boolean;
}) {
  return (
    <>
      {props.plainLanguage !== undefined && (
        <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">
          {props.plainLanguage}
        </p>
      )}
      <IntentFactList rows={props.rows} />
      {props.proof !== undefined && (
        <p className="text-[0.9375rem] whitespace-pre-wrap text-scout-subtle">
          {props.proof}
        </p>
      )}
      {props.query !== undefined && (
        <Disclosure label={props.binding ? "Binding SQL" : "ScoutQL"}>
          <ScoutQlCode queryText={props.query} />
        </Disclosure>
      )}
    </>
  );
}

function askedRow(originalText: string | undefined): FactRow[] {
  return originalText === undefined
    ? []
    : [{ label: "Asked", value: originalText }];
}

export function ExploreDareDraftCard(props: { draft: DareDraftCardData }) {
  const { draft } = props;
  return (
    <IntentPanel
      state="draft"
      title={`Dare #${draft.dareId.toString()} draft`}
      status={`Revision ${draft.revision.toString()}`}
    >
      <DareTerms
        plainLanguage={draft.plainLanguage}
        proof={undefined}
        rows={[
          ...askedRow(draft.originalText),
          { label: "Who", value: draft.targetAliases.join(", ") },
          { label: "Stake", value: `${draft.openingStake.toString()} BB` },
        ]}
        query={draft.canonicalScoutQl}
        binding={draft.sqlIsBinding === true}
      />
    </IntentPanel>
  );
}

function persistedDareOutcome(
  action: DareIntentCardData["action"],
  status:
    | { state: "consumed" | "expired" | "pending"; result: unknown }
    | undefined,
): IntentConfirmationOutcome | null {
  if (status?.state === "consumed") {
    return classifyDareIntentConfirmation(action, {
      kind: "already_consumed",
      result: status.result,
    });
  }
  return status?.state === "expired"
    ? classifyDareIntentConfirmation(action, { kind: "intent_expired" })
    : null;
}

const DARE_WORDS: Record<
  DareIntentCardData["action"],
  { readonly confirm: string; readonly waiting: string; readonly done: string }
> = {
  fund: { confirm: "Fund it", waiting: "Not funded", done: "Funded" },
  accept: { confirm: "Accept it", waiting: "Not accepted", done: "Accepted" },
  decline: { confirm: "Decline it", waiting: "Not declined", done: "Declined" },
  contribute: { confirm: "Add to it", waiting: "Not added", done: "Added" },
  cancel: {
    confirm: "Cancel the dare",
    waiting: "Not cancelled",
    done: "Cancelled",
  },
};

function dareStatus(
  action: DareIntentCardData["action"],
  state: ConfirmationCardState,
): string {
  const words = DARE_WORDS[action];
  if (state === "confirmed") return words.done;
  return state === "expired" ? `Expired · ${words.waiting}` : words.waiting;
}

export function ExploreDareIntentCard(props: { intent: DareIntentCardData }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const nowMs = useNow();
  const [outcome, setOutcome] = useState<IntentConfirmationOutcome | null>(
    null,
  );
  const mutation = useMutation(
    trpc.explore.confirmDareIntent.mutationOptions(),
  );
  const persisted = useQuery(
    trpc.explore.intentStatus.queryOptions({ intentId: props.intent.intentId }),
  );
  const expiresInMs = new Date(props.intent.expiresAt).getTime() - nowMs;
  const displayedOutcome =
    outcome ?? persistedDareOutcome(props.intent.action, persisted.data);
  const state = confirmationCardState({
    outcome: displayedOutcome,
    confirming: mutation.isPending,
    expired: expiresInMs <= 0,
  });
  function confirm(): void {
    mutation.mutate(
      { intentId: props.intent.intentId },
      {
        onSuccess: (result) => {
          setOutcome(
            classifyDareIntentConfirmation(props.intent.action, result),
          );
          void queryClient.invalidateQueries({
            queryKey: trpc.dares.dareList.pathKey(),
          });
          void queryClient.invalidateQueries({
            queryKey: trpc.dares.dareInspect.pathKey(),
          });
          void queryClient.invalidateQueries({
            queryKey: trpc.explore.intentStatus.queryKey({
              intentId: props.intent.intentId,
            }),
          });
        },
      },
    );
  }

  const { intent } = props;
  const answerable =
    state !== "expired" &&
    expiresInMs > 0 &&
    (displayedOutcome === null || displayedOutcome.retryable);
  return (
    <IntentPanel
      state={state}
      title={`Dare #${intent.dareId.toString()}`}
      status={dareStatus(intent.action, state)}
      expiresInMs={expiresInMs}
    >
      <DareTerms
        plainLanguage={intent.plainLanguage}
        proof={intent.semanticProofPlan}
        rows={[
          ...askedRow(intent.originalText),
          { label: "Revision", value: intent.revision.toString() },
        ]}
        query={intent.canonicalScoutQl}
        binding={intent.sqlIsBinding === true}
      />
      {answerable && (
        <Chip variant="go" disabled={mutation.isPending} onClick={confirm}>
          {mutation.isPending
            ? "Confirming…"
            : displayedOutcome === null
              ? DARE_WORDS[intent.action].confirm
              : "Try again"}
        </Chip>
      )}
      <DareMessages
        outcome={displayedOutcome}
        warning={outcome?.deliveryWarning}
        errors={[persisted.error?.message, mutation.error?.message]}
      />
    </IntentPanel>
  );
}

function DareMessages(props: {
  readonly outcome: IntentConfirmationOutcome | null;
  readonly warning: string | null | undefined;
  readonly errors: readonly (string | undefined)[];
}) {
  const { outcome } = props;
  const failures = [props.warning, ...props.errors].filter(
    (message) => message !== null && message !== undefined,
  );
  return (
    <>
      {outcome !== null && (
        <IntentMessage failed={outcome.status === "failed"}>
          <span className="inline-block first-letter:capitalize">
            {outcome.message}
          </span>
        </IntentMessage>
      )}
      {failures.map((message) => (
        <IntentMessage key={message} failed>
          {message}
        </IntentMessage>
      ))}
    </>
  );
}
