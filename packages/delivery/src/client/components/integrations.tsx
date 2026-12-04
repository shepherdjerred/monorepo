import { useQuery } from "@tanstack/react-query";
import type { Link as ToolLink } from "@shepherdjerred/ops-model/snapshot.ts";
import type {
  CiRun,
  CiStage,
  CiWorkflow,
  ImageCheck,
  UnavailableReason,
} from "#shared/hub/integration-contract.ts";
import { queries } from "#client/queries.ts";
import { imageCheckStanding, imageCheckSummary } from "#client/presentation.ts";
import { Status } from "./status.tsx";
import { Elapsed } from "#client/components/moment.tsx";
import {
  RelativeTime,
  Disclosure,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { ShortSha, ToolLinks } from "./links.tsx";
import { ErrorNotice } from "./notices.tsx";
import { Fact, Facts } from "./facts.tsx";

const REASONS: Record<UnavailableReason, string> = {
  "not-configured": "Not configured",
  disabled: "Turned off",
  "not-applicable": "Not applicable",
  "upstream-error": "Upstream error",
  timeout: "Timed out",
};

/** Reasons that only mean a lookup is not set up here, not that anything failed. */
const OFF: ReadonlySet<UnavailableReason> = new Set([
  "disabled",
  "not-configured",
]);

function Unavailable({
  reason,
  detail,
  links,
}: {
  reason: UnavailableReason;
  detail: string;
  links: ToolLink[];
}) {
  return (
    <div className="ui-section-body integration-unavailable">
      <p>
        <strong>{REASONS[reason]}.</strong> {detail}
      </p>
      <ToolLinks links={links} />
    </div>
  );
}

const STAGE_TITLES: Record<CiStage, string> = {
  test: "Tests",
  build: "Build",
  publish: "Publish",
  other: "Other checks",
};

function Workflow({ workflow }: { workflow: CiWorkflow }) {
  return (
    <li>
      <Disclosure
        defaultOpen={workflow.status === "failed"}
        title={
          <span className="workflow-title">
            <Status value={workflow.status} />
            <strong>{workflow.name}</strong>
            {workflow.startedAt !== null && (
              <Elapsed start={workflow.startedAt} end={workflow.finishedAt} />
            )}
          </span>
        }
      >
        <ol className="steps">
          {workflow.steps.map((step) => (
            <li key={step.pid}>
              <Status value={step.status} />
              <a href={step.url}>{step.name}</a>
              {step.status === "failed" && (
                <span className="ui-muted"> exit {step.exitCode}</span>
              )}
            </li>
          ))}
        </ol>
      </Disclosure>
    </li>
  );
}

function CiRunBody({ run }: { run: CiRun }) {
  return (
    <>
      <p className="ui-section-body detail-summary">
        <Status value={run.status} />
        <a href={run.url}>
          Woodpecker #{run.number}
          <span aria-hidden="true"> ↗</span>
        </a>
        <span>
          {run.event} on {run.branch}
        </span>
        {run.startedAt !== null && (
          <Elapsed start={run.startedAt} end={run.finishedAt} />
        )}
      </p>
      {(["test", "build", "publish", "other"] as const).map((stage) => {
        const workflows = run.workflows.filter(
          (workflow) => workflow.stage === stage,
        );
        return workflows.length === 0 ? null : (
          <Section key={stage} title={STAGE_TITLES[stage]} headingLevel={3}>
            <ul className="workflows">
              {workflows.map((workflow) => (
                <Workflow key={workflow.pid} workflow={workflow} />
              ))}
            </ul>
          </Section>
        );
      })}
    </>
  );
}

export function CiRunPanel({ buildId }: { buildId: string }) {
  const ci = useQuery(queries.ci(buildId));
  return (
    <Section title="Build and tests">
      {ci.isPending && <State kind="loading">Loading CI run…</State>}
      {ci.error !== null && <ErrorNotice error={ci.error} />}
      {ci.data?.state === "unavailable" && <Unavailable {...ci.data} />}
      {ci.data?.state === "available" && <CiRunBody run={ci.data.data} />}
    </Section>
  );
}

export function SourcePanel({
  buildId,
  sha,
}: {
  buildId: string;
  sha: string;
}) {
  const source = useQuery(queries.source(buildId));
  return (
    <Section title="Source">
      {source.isPending && <State kind="loading">Loading commit…</State>}
      {source.error !== null && <ErrorNotice error={source.error} />}
      {source.data?.state === "unavailable" && (
        <>
          <p className="ui-section-body mono">{sha}</p>
          {/* Lookups switched off by configuration are no news to a reader:
              the full sha and its GitHub link say all there is. */}
          {OFF.has(source.data.reason) ? (
            <div className="ui-section-body">
              <ToolLinks links={source.data.links} />
            </div>
          ) : (
            <Unavailable {...source.data} />
          )}
        </>
      )}
      {source.data?.state === "available" && (
        <div className="ui-section-body source">
          <p className="source-headline">
            <strong>{source.data.data.headline}</strong>
          </p>
          <p className="ui-muted">
            <ShortSha sha={source.data.data.sha} /> by{" "}
            {source.data.data.authorLogin ??
              source.data.data.authorName ??
              "unknown author"}{" "}
            · <RelativeTime value={source.data.data.committedAt} />
          </p>
          {source.data.data.pullRequest !== null && (
            <p>
              <a href={source.data.data.pullRequest.url}>
                #{source.data.data.pullRequest.number}{" "}
                {source.data.data.pullRequest.title}
                <span aria-hidden="true"> ↗</span>
              </a>
            </p>
          )}
          {source.data.data.body !== "" && (
            <Disclosure title="Commit message">
              <pre className="commit-body">{source.data.data.body}</pre>
            </Disclosure>
          )}
          <ToolLinks links={source.data.links} />
        </div>
      )}
    </Section>
  );
}

/**
 * One image check's pill: the accepted digest, the desired release's digest
 * Delivery has not accepted (asked for, so not red), or a wrong image.
 */
function ImageStatus({ check }: { check: ImageCheck }) {
  switch (imageCheckStanding(check)) {
    case "accepted": {
      return <Status value="succeeded" />;
    }
    case "desired": {
      return <Status value="unknown" label="not accepted" />;
    }
    case "wrong": {
      return <Status value="failed" />;
    }
  }
}

export function RuntimePanel({ environmentId }: { environmentId: string }) {
  const runtime = useQuery(queries.runtime(environmentId));
  return (
    <Section title="Live runtime">
      {runtime.isPending && <State kind="loading">Reading ArgoCD…</State>}
      {runtime.error !== null && <ErrorNotice error={runtime.error} />}
      {runtime.data?.state === "unavailable" && (
        <Unavailable {...runtime.data} />
      )}
      {runtime.data?.state === "available" && (
        <>
          <Facts>
            <Fact label="Sync">{runtime.data.data.syncStatus}</Fact>
            <Fact label="Health">{runtime.data.data.healthStatus}</Fact>
            <Fact label="Argo revision" mono>
              {runtime.data.data.syncRevision ?? "—"}
            </Fact>
            <Fact label="Last operation">
              {runtime.data.data.operationPhase ?? "None"}
              {runtime.data.data.operationFinishedAt !== null && (
                <>
                  {" · "}
                  <RelativeTime value={runtime.data.data.operationFinishedAt} />
                </>
              )}
            </Fact>
          </Facts>
          {runtime.data.data.reconciledAt !== null && (
            <p className="ui-section-body ui-muted">
              ArgoCD reconciled{" "}
              <RelativeTime value={runtime.data.data.reconciledAt} />
            </p>
          )}
          {runtime.data.data.imageChecks.length > 0 && (
            <ul className="image-checks ui-section-body">
              {runtime.data.data.imageChecks.map((check) => (
                <li key={check.component}>
                  <ImageStatus check={check} /> {check.component}{" "}
                  {imageCheckSummary(check)}
                  {check.unexpected.length > 0 && (
                    <ul aria-label={`${check.component} unexpected images`}>
                      {check.unexpected.map((image) => (
                        <li key={image} className="mono">
                          {image}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="ui-section-body">
            <ToolLinks links={runtime.data.links} />
          </div>
        </>
      )}
    </Section>
  );
}
