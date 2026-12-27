import { createRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { RouteData } from "#client/routes/route-data.tsx";
import type { RecoveryIntentV2 } from "#shared/recovery-intent.ts";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import { PageHeader } from "#client/components/page-header.tsx";
import { Status } from "#client/components/status.tsx";
import {
  RelativeTime,
  Disclosure,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { DeploymentLink } from "#client/model/selection-facts.tsx";
import { Route as rootRoute } from "./root.tsx";
import { Fact, Facts } from "#client/components/facts.tsx";
import {
  CliRecoveryCommand,
  deliveryCli,
} from "#client/components/copyable.tsx";
import { RecordedText } from "#client/components/receipt.tsx";

/** One operator-authorised inspection of a `recovery-required` deployment (4.15). */
function RecoveryIntentPage() {
  const { _splat: intentId = "" } = Route.useParams();
  const query = useQuery(queries.recoveryIntent(intentId));
  return (
    <RouteData query={query}>
      {(intent) => <RecoveryIntentContent intent={intent} />}
    </RouteData>
  );
}

function RecoveryIntentContent({ intent }: { intent: RecoveryIntentV2 }) {
  return (
    <>
      <PageHeader
        lead={<DeploymentLink id={intent.deploymentId} />}
        title={`Recovery intent ${String(intent.sequence)}`}
        description={
          <span role="status" className="detail-summary">
            <Status value={intent.outcome} />
            <span>{intent.kind}</span>
            <span>
              requested by {intent.requestedBy}{" "}
              <RelativeTime value={intent.createdAt} />
            </span>
          </span>
        }
      />
      <Section title="Inspection">
        <Facts>
          <Fact label="Deployment">
            <DeploymentLink id={intent.deploymentId} />
          </Fact>
          <Fact label="Step">{intent.step ?? "Whole deployment"}</Fact>
          <Fact label="Expected generation">{intent.expectedGeneration}</Fact>
          <Fact label="Settled">
            {intent.settledAt === null ? (
              "Pending"
            ) : (
              <RelativeTime value={intent.settledAt} />
            )}
          </Fact>
        </Facts>
        <div className="ui-section-body">
          <p>{intent.reason}</p>
          <p className="ui-muted">
            Settlement reads the target with a credential the executor does not
            hold, rechecks this fingerprint and generation, and keeps the
            deployment&apos;s result and the accepted selection.
          </p>
          <CliRecoveryCommand
            heading="Inspect via CLI"
            label="Copy recovery inspection command"
            command={deliveryCli.recoveryIntent(intent.id)}
          />
        </div>
        <Disclosure title="Snapshot fingerprint">
          <p className="mono">{intent.fingerprint}</p>
        </Disclosure>
      </Section>
      <Section title="Inspection evidence">
        {intent.evidence.length === 0 ? (
          <State kind="empty">
            The independent reader has recorded nothing yet.
          </State>
        ) : (
          <ul className="evidence intent-list">
            {intent.evidence.map((item) => (
              <li key={`${item.kind}:${item.summary}`}>
                <span className="kind-label">{item.kind}</span>
                <RecordedText text={item.summary} />
                {item.url !== undefined && (
                  <a href={item.url}>
                    View evidence<span aria-hidden="true"> ↗</span>
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: "/recovery-intents/$",
  loader: ({ context, params }) => {
    void prefetchRouteQuery(
      context.queryClient,
      queries.recoveryIntent(params._splat ?? ""),
    );
  },
  component: RecoveryIntentPage,
});
