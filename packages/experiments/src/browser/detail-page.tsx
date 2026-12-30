import {
  BackLink,
  Banner,
  Button,
  DescriptionList,
  HeaderBar,
  Section,
  State,
  Timeline,
  type TimelineItem,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { RouterLink, routerHrefLink } from "@shepherdjerred/console-client";

import type {
  Experiment,
  ExperimentEvent,
  ExperimentPlan,
} from "@shepherdjerred/experiments/contract";
import { experimentDetailQuery, useExperimentsApi } from "./api.ts";
import { ACTIONS, ActionCard, type DetailAction } from "./detail-actions.tsx";
import {
  DECISIONS,
  EXPERIMENTS_PATH,
  PLAN_FIELDS,
  ExperimentLoadError,
  ExperimentMentionsSection,
  ExperimentRefreshWarning,
  ExperimentStatus,
  ExperimentTime,
  LinkedReference,
  ReviewDate,
  experimentRef,
} from "./presentation.tsx";

function PlanDetails({ plan }: { readonly plan: ExperimentPlan }) {
  const populated = PLAN_FIELDS.filter(({ name }) => plan[name] !== "");
  if (populated.length === 0) return <p>No plan details yet.</p>;
  return (
    <DescriptionList
      layout="rail"
      items={populated.map(({ name, label }) => ({
        label: label.replace(" (optional)", ""),
        value: <span className="experiments-prose">{plan[name]}</span>,
      }))}
    />
  );
}

type EventSummary = Pick<TimelineItem, "title" | "detail">;

function evidenceEventSummary(
  event: Extract<ExperimentEvent, { kind: "evidence" }>,
): EventSummary {
  const { flagChange } = event;
  return {
    title: "Evidence added",
    detail: (
      <>
        <p className="experiments-prose">{event.note}</p>
        {event.link !== undefined && (
          <p>
            <LinkedReference link={event.link} />
          </p>
        )}
        {flagChange !== undefined && (
          <details>
            <summary>Flag change · revision {flagChange.revision}</summary>
            <p>
              <LinkedReference
                link={{
                  kind: "flag",
                  deployment: flagChange.deployment,
                  key: flagChange.key,
                }}
              />
            </p>
            <DescriptionList
              layout="rail"
              items={[
                {
                  label: "Before",
                  value: (
                    <span className="experiments-prose">
                      {flagChange.before || "—"}
                    </span>
                  ),
                },
                {
                  label: "After",
                  value: (
                    <span className="experiments-prose">
                      {flagChange.after || "—"}
                    </span>
                  ),
                },
                {
                  label: "Observed at",
                  value: <ExperimentTime date={flagChange.changedAt} />,
                },
              ]}
            />
          </details>
        )}
      </>
    ),
  };
}

function reviewEventSummary(
  event: Extract<ExperimentEvent, { kind: "review" }>,
): EventSummary {
  return {
    title: DECISIONS[event.outcome],
    detail: (
      <>
        <p className="experiments-prose">{event.rationale}</p>
        {event.reviewDate !== undefined && (
          <p>
            New review date · <ReviewDate date={event.reviewDate} />
          </p>
        )}
        {event.waiveEvidenceReason !== undefined && (
          <p className="experiments-prose">
            Evidence waived · {event.waiveEvidenceReason}
          </p>
        )}
      </>
    ),
  };
}

function eventSummary(event: ExperimentEvent): EventSummary {
  switch (event.kind) {
    case "created":
      return { title: "Draft created" };
    case "edited":
      return { title: "Draft edited" };
    case "started":
      return { title: "Experiment started" };
    case "discarded":
      return {
        title: "Draft discarded",
        ...(event.reason === undefined
          ? {}
          : { detail: <p className="experiments-prose">{event.reason}</p> }),
      };
    case "amendment":
      return {
        title: "Plan amended",
        detail: (
          <>
            <p className="experiments-prose">{event.rationale}</p>
            <details>
              <summary>Amended plan</summary>
              <PlanDetails plan={event.plan} />
            </details>
          </>
        ),
      };
    case "link":
      return {
        title: "Reference added",
        detail: <LinkedReference link={event.link} />,
      };
    case "evidence":
      return evidenceEventSummary(event);
    case "handoff":
      return {
        title: `Owner handed off: ${event.fromOwner} → ${event.toOwner}`,
        ...(event.note === undefined
          ? {}
          : { detail: <p className="experiments-prose">{event.note}</p> }),
      };
    case "review":
      return reviewEventSummary(event);
  }
}

function ActivityTimeline({
  events,
}: {
  readonly events: readonly ExperimentEvent[];
}) {
  return (
    <Timeline
      label="Experiment activity"
      items={events.toReversed().map((event) => ({
        id: String(event.revision),
        when: event.at,
        actor: event.actor,
        ...eventSummary(event),
      }))}
    />
  );
}

const DETAIL_ACTIONS = {
  draft: ["start", "edit", "link", "handoff", "discard"],
  running: ["review", "evidence", "link", "handoff", "amend"],
  decided: [],
  discarded: [],
} as const satisfies Readonly<
  Record<Experiment["status"], readonly DetailAction[]>
>;

function ExperimentDetail({
  api,
  experiment,
  refreshWarning,
}: {
  readonly api: string;
  readonly experiment: Experiment;
  readonly refreshWarning: ReactNode;
}) {
  const [open, setOpen] = useState<{
    action: DetailAction;
    snapshot: Experiment;
  }>();
  const [notice, setNotice] = useState("");
  const actions = DETAIL_ACTIONS[experiment.status];

  return (
    <>
      <HeaderBar
        titleId="main-heading"
        lead={
          <BackLink
            href={EXPERIMENTS_PATH}
            label="Experiments"
            renderLink={routerHrefLink}
          />
        }
        title={experiment.title}
        focusOnMount
        meta={
          <span className="experiments-summary">
            {experiment.identifier !== undefined && (
              <span className="ui-mono ui-muted">{experiment.identifier}</span>
            )}
            <ExperimentStatus item={experiment} />
            <span>{experiment.owner}</span>
            <span>Evidence · {String(experiment.evidenceCount)}</span>
            {experiment.reviewDate !== null && (
              <span>
                Review · <ReviewDate date={experiment.reviewDate} />
              </span>
            )}
          </span>
        }
        actions={
          open === undefined && actions.length > 0
            ? actions.map((action, index) => (
                <Button
                  key={action}
                  type="button"
                  variant={
                    action === "discard"
                      ? "danger"
                      : index === 0
                        ? "primary"
                        : "default"
                  }
                  onClick={() => {
                    setNotice("");
                    setOpen({ action, snapshot: experiment });
                  }}
                >
                  {ACTIONS[action].title}
                </Button>
              ))
            : undefined
        }
      />
      {refreshWarning}
      {notice !== "" && (
        <Banner severity="ok" role="status">
          {notice}
        </Banner>
      )}
      {open !== undefined && (
        <ActionCard
          api={api}
          experiment={open.snapshot}
          action={open.action}
          onSaved={() => {
            setNotice(ACTIONS[open.action].success);
            setOpen(undefined);
          }}
          onCancel={() => {
            setOpen(undefined);
          }}
        />
      )}
      <div className="ui-columns">
        <Section
          title={experiment.originalPlan === null ? "Plan" : "Current plan"}
        >
          <div className="ui-section-body">
            <PlanDetails plan={experiment.plan} />
            {experiment.originalPlan !== null && (
              <details>
                <summary>Original plan</summary>
                <p>
                  Original review date ·{" "}
                  <ReviewDate date={experiment.originalReviewDate} />
                </p>
                <PlanDetails plan={experiment.originalPlan} />
              </details>
            )}
          </div>
        </Section>
        <Section title="Activity">
          <div className="ui-section-body">
            <ActivityTimeline events={experiment.timeline} />
          </div>
        </Section>
      </div>
      <ExperimentMentionsSection api={api} id={experimentRef(experiment)} />
    </>
  );
}

function ExperimentDetailPlaceholder({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <>
      <HeaderBar
        titleId="main-heading"
        title="Experiment"
        lead={
          <RouterLink href={EXPERIMENTS_PATH}>Back to experiments</RouterLink>
        }
      />
      {children}
    </>
  );
}

export function ExperimentDetailPage({
  api,
  id,
}: {
  readonly api: string;
  /** The experiment id from the page's path. */
  readonly id: string;
}) {
  const detailQuery = useQuery(
    experimentDetailQuery(useExperimentsApi(api), id),
  );
  const detail = Loaded.fromQueryOutcome(detailQuery);

  function retry(): void {
    void detailQuery.refetch();
  }

  return (
    <main id="main" className="experiments-page">
      <LoadingBlock
        values={{ detail }}
        fallback={
          <ExperimentDetailPlaceholder>
            <State kind="loading">Loading experiment…</State>
          </ExperimentDetailPlaceholder>
        }
        renderError={(errors) => (
          <ExperimentDetailPlaceholder>
            <ExperimentLoadError
              errors={errors}
              fetching={detail.fetching}
              retry={retry}
            />
          </ExperimentDetailPlaceholder>
        )}
      >
        {({ detail: experiment }, meta) => (
          <ExperimentDetail
            key={experiment.id}
            api={api}
            experiment={experiment}
            refreshWarning={
              <ExperimentRefreshWarning
                errors={meta.errors}
                fetching={meta.fetching}
                retry={retry}
              />
            }
          />
        )}
      </LoadingBlock>
    </main>
  );
}
