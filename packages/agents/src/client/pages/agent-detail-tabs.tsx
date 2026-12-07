import type {
  AgentPlan,
  AgentSnapshot,
  AgentWorktree,
} from "#shared/contract.ts";
import {
  Chip,
  CopyButton,
  RelativeTime,
  Section,
  State,
  Timeline,
  formatBytes,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { StaleBanner } from "#client/components/stale-banner.tsx";
import {
  describeSnapshotChanges,
  formatShortTime,
  snapshotEventLabel,
  snapshotEventSeverity,
} from "#client/format.ts";
import { useTRPC } from "#client/trpc.ts";
import {
  QueryErrorState,
  TranscriptBody,
  WorktreesTable,
} from "#client/ui.tsx";

export function TranscriptTab({
  agentKey,
}: {
  readonly agentKey: string;
}): React.JSX.Element {
  const trpc = useTRPC();
  const transcriptQuery = useQuery(
    trpc.agents.transcript.queryOptions({
      agentKey,
      limit: 500,
      offset: 0,
    }),
  );

  return (
    <LoadingBlock
      values={{
        transcript: Loaded.fromQuery(transcriptQuery, ["transcript"]),
      }}
      fallback={<State kind="loading">Loading archived transcript…</State>}
      renderError={(errors) => (
        <QueryErrorState
          message={`Failed to load transcript: ${Loaded.messageOf(errors[0].error)}`}
          onRetry={() => {
            void transcriptQuery.refetch();
          }}
        />
      )}
    >
      {({ transcript }, meta) => (
        <>
          <StaleBanner errors={meta.errors} label="Transcript" />
          <TranscriptBody
            transcript={transcript}
            listClassName="agents-transcript-list"
            turnClassName="agents-turn"
            headClassName="agents-turn-head"
            bodyClassName="agents-turn-body"
            showSourceChip
          />
        </>
      )}
    </LoadingBlock>
  );
}

export function PlansTab({
  plans,
  selectedPlanId,
  onSelectPlan,
}: {
  readonly plans: readonly AgentPlan[];
  readonly selectedPlanId: string | undefined;
  readonly onSelectPlan: (planId: string) => void;
}): React.JSX.Element {
  const trpc = useTRPC();
  const activePlan =
    plans.find((plan) => plan.id === selectedPlanId) ?? plans[0];

  const planContentQuery = useQuery({
    ...trpc.agents.planContent.queryOptions({
      planId: activePlan?.id,
    }),
    enabled: activePlan !== undefined,
  });

  if (activePlan === undefined || plans.length === 0) {
    return (
      <State kind="empty">No preserved plans recorded for this agent.</State>
    );
  }

  return (
    <Section title="Preserved plans" count={plans.length}>
      <div className="agents-plans-layout">
        <div
          className="agents-plans-sidebar"
          role="list"
          aria-label="Preserved plans list"
        >
          {plans.map((plan) => {
            const isSelected = plan.id === activePlan.id;
            return (
              <button
                key={plan.id}
                type="button"
                className="agents-plan-item"
                aria-current={isSelected ? "true" : undefined}
                onClick={() => {
                  onSelectPlan(plan.id);
                }}
              >
                <strong>{plan.title}</strong>
                <span className="agents-key">{plan.sourcePath}</span>
                <span className="agents-muted">
                  {`${formatBytes(plan.bytes)} · Updated `}
                  <RelativeTime value={plan.updatedAt} />
                </span>
              </button>
            );
          })}
        </div>

        <div className="agents-plan-viewer">
          <div className="agents-plan-meta">
            <div>
              <strong>{activePlan.title}</strong>
              <div className="agents-key">{activePlan.sourcePath}</div>
            </div>
            <div className="agents-chips">
              <Chip label="Size" value={formatBytes(activePlan.bytes)} />
              <Chip label="SHA" value={activePlan.sha256.slice(0, 12)} />
              {activePlan.artifactUrl === null ? null : (
                <Chip href={activePlan.artifactUrl} external>
                  Artifact
                </Chip>
              )}
              {planContentQuery.data === undefined ? null : (
                <CopyButton
                  text={planContentQuery.data.content}
                  label="Copy markdown"
                  variant="text"
                />
              )}
            </div>
          </div>

          <LoadingBlock
            values={{
              planContent: Loaded.fromQuery(planContentQuery, ["planContent"]),
            }}
            fallback={<State kind="loading">Loading preserved plan…</State>}
            renderError={(errors) => (
              <QueryErrorState
                message={`Failed to load plan content: ${Loaded.messageOf(errors[0].error)}`}
                onRetry={() => {
                  void planContentQuery.refetch();
                }}
              />
            )}
          >
            {({ planContent }, meta) => (
              <>
                <StaleBanner errors={meta.errors} label="Plan content" />
                <article
                  className="agents-markdown"
                  aria-label={`Plan: ${planContent.plan.title}`}
                >
                  <Markdown remarkPlugins={[remarkGfm]}>
                    {planContent.content}
                  </Markdown>
                </article>
              </>
            )}
          </LoadingBlock>
        </div>
      </div>
    </Section>
  );
}

export function WorktreesTab({
  worktrees,
}: {
  readonly worktrees: readonly AgentWorktree[];
}): React.JSX.Element {
  return (
    <WorktreesTable
      worktrees={worktrees}
      wrapClassName="agents-table-wrap"
      chipsClassName="agents-chips"
      mutedClassName="agents-muted"
      formatTime={formatShortTime}
      showFullTimestamps
      emptyMessage="No worktrees have been recorded for this agent."
    />
  );
}

export function TimelineTab({
  snapshots,
}: {
  readonly snapshots: readonly AgentSnapshot[];
}): React.JSX.Element {
  return (
    <Section title="State & metadata history" count={snapshots.length}>
      <div className="agents-detail-section-pad">
        <Timeline
          label="Agent event history"
          emptyMessage="No snapshots recorded for this agent yet."
          items={snapshots.map((snapshot) => {
            const changes = describeSnapshotChanges(snapshot);
            return {
              id: snapshot.id,
              when: snapshot.recordedAt,
              title: snapshotEventLabel(snapshot.eventKind),
              severity: snapshotEventSeverity(snapshot.eventKind),
              detail:
                changes.length === 0 ? undefined : (
                  <span className="agents-key">{changes.join(" · ")}</span>
                ),
            };
          })}
        />
      </div>
    </Section>
  );
}
