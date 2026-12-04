import { Link } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";
import type {
  PipelineAction,
  PipelineStage,
  Transition,
} from "#shared/hub/hub-contract.ts";
import { Status } from "#client/components/status.tsx";
import { Elapsed } from "#client/components/moment.tsx";
import { ButtonLink, RelativeTime } from "@shepherdjerred/console-ui";
import { ShortSha, TargetLink, ToolLinks } from "#client/components/links.tsx";
import { Disclosure } from "#client/components/disclosure.tsx";
import {
  actionDetail,
  stageActionList,
  stageSummary,
} from "./pipeline-view-model.ts";
import { revisionLabel } from "#client/components/identifier.tsx";

function transitionLabel(transition: Transition) {
  if (!transition.enabled) return "Disabled for this environment";
  switch (transition.mode) {
    case "automatic": {
      return "Automatic";
    }
    case "manual": {
      return "On request";
    }
    case "promotion": {
      return "Promotion";
    }
    case "approval": {
      return "Approval required";
    }
  }
}

export function TransitionMarker({ transition }: { transition: Transition }) {
  return (
    <div
      className={`transition transition-${transition.enabled ? transition.mode : "disabled"}`}
    >
      <span className="transition-arrow" aria-hidden="true" />
      <span className="transition-label">{transitionLabel(transition)}</span>
    </div>
  );
}

/**
 * A step still recorded as running when its deployment ended: the server
 * gives it the deployment's finish, and nothing reported how it ended.
 */
function interrupted(action: PipelineAction) {
  return action.status === "running" && action.finishedAt !== null;
}

/**
 * What an unfinished action's clock measures: how long it has waited for a
 * person or in the queue, or run. "Running" is said only of work under way.
 */
export function ongoingWords(status: PipelineAction["status"]) {
  switch (status) {
    case "awaiting_approval": {
      return "awaiting approval for";
    }
    case "queued":
    case "pending": {
      return "waiting for";
    }
    case "running":
    case "succeeded":
    case "failed":
    case "canceled":
    case "not_started": {
      return "running";
    }
  }
}

function ActionRow({ action }: { action: PipelineAction }) {
  const detail = actionDetail(action);
  return (
    <li className="action">
      {interrupted(action) ? (
        <Status
          value="unknown"
          label={
            action.readback === undefined
              ? "interrupted · outcome unknown"
              : `interrupted · recovery read back phase ${action.readback}`
          }
          hideLabel
        />
      ) : (
        <Status value={action.status} hideLabel />
      )}
      <div className="action-body">
        <strong className="action-title">
          {action.target === null ? (
            action.title
          ) : (
            <TargetLink target={action.target}>{action.title}</TargetLink>
          )}
        </strong>
        {detail !== null && <p className="action-text">{detail}</p>}
        <p className="action-text action-meta">
          {action.startedAt !== null && (
            <>
              {action.spanLabel !== undefined && `${action.spanLabel} `}
              <Elapsed
                start={action.startedAt}
                end={action.finishedAt}
                ongoing={ongoingWords(action.status)}
              />
            </>
          )}
          {action.startedAt === null && action.finishedAt !== null && (
            <RelativeTime value={action.finishedAt} />
          )}
        </p>
        <ToolLinks links={action.links} />
      </div>
    </li>
  );
}

function Revision({ stage }: { stage: PipelineStage }) {
  const execution = stage.execution;
  if (execution === null) return null;
  const label = (
    <>
      {execution.revision !== null && `${revisionLabel(execution.revision)} · `}
      {execution.sourceRevision === null ? (
        "composed"
      ) : (
        <ShortSha sha={execution.sourceRevision} />
      )}
    </>
  );
  return (
    <p className="stage-revision">
      {execution.buildId === null ? (
        execution.versionSetId === null ? (
          label
        ) : (
          <TargetLink
            target={{ kind: "versionSet", id: execution.versionSetId }}
          >
            {label}
          </TargetLink>
        )
      ) : (
        <TargetLink target={{ kind: "build", id: execution.buildId }}>
          {label}
        </TargetLink>
      )}
    </p>
  );
}

function ActionList({
  label,
  actions,
}: {
  label: string;
  actions: PipelineAction[];
}) {
  return (
    <ol className="actions" aria-label={label}>
      {actions.map((action) => (
        <ActionRow key={action.key} action={action} />
      ))}
    </ol>
  );
}

export function StageCard({
  stage,
  standing,
}: {
  stage: PipelineStage;
  /** A line under the heading saying where the stage stands, when the page knows. */
  standing?: ReactNode;
}) {
  const heading = useId();
  const { inline, collapsed } = stageActionList(stage);
  return (
    <section className="stage-card" aria-labelledby={heading}>
      <header className="stage-header">
        <h3 id={heading} className="stage-title">
          {stage.environmentId === null ? (
            stage.title
          ) : (
            <Link
              to="/environments/$"
              params={{ _splat: stage.environmentId }}
              className="stage-link"
            >
              {stage.title}
            </Link>
          )}
        </h3>
        <Status value={stage.status} />
      </header>
      {standing}
      <Revision stage={stage} />
      {/* A collapsed list's own summary counts its outcomes. */}
      {collapsed === null && (
        <p className="stage-summary">{stageSummary(stage)}</p>
      )}
      {inline.length > 0 && (
        <ActionList label={`${stage.title} actions`} actions={inline} />
      )}
      {collapsed !== null && (
        <Disclosure
          bleed="inline"
          title={collapsed.summary}
          defaultOpen={collapsed.open}
        >
          <ActionList
            label={`${stage.title} ${collapsed.label}`}
            actions={collapsed.actions}
          />
        </Disclosure>
      )}
      {stage.environmentId !== null &&
        stage.transition?.mode === "promotion" && (
          <ButtonLink
            className="stage-promote"
            render={
              <Link
                to="/environments/$"
                params={{ _splat: stage.environmentId }}
                search={{ release: "promote" }}
              />
            }
          >
            Promote…
          </ButtonLink>
        )}
    </section>
  );
}
