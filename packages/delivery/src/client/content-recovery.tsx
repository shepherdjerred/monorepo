import { Fact, Facts } from "#client/components/facts.tsx";
import {
  CliRecoveryCommand,
  deliveryCli,
} from "#client/components/copyable.tsx";
import type { DeploymentDetail } from "#shared/contract.ts";
import { NativeIntentHeading } from "./native-intent-heading.tsx";
import { Deadline } from "#client/components/moment.tsx";
import { Notice } from "#client/components/notices.tsx";
import { Disclosure, Section, State } from "@shepherdjerred/console-ui";

type RecoveryDetail = {
  pipeline: Pick<DeploymentDetail["pipeline"], "definition">;
  deployment: Pick<
    DeploymentDetail["deployment"],
    "id" | "recoveryRequired" | "versionSetRevisionId"
  >;
  environment: Pick<DeploymentDetail["environment"], "generation">;
  contentRecoveries: DeploymentDetail["contentRecoveries"];
};

export function ContentRecovery({ detail }: { detail: RecoveryDetail }) {
  const policy = detail.pipeline.definition;
  if (policy.kind !== "argocd" && policy.kind !== "static-site") return null;
  const forum = policy.kind === "argocd" && policy.forumRelease !== undefined;
  const site = policy.kind === "static-site" || policy.scoutSite !== undefined;
  if (!forum && !site) return null;
  const domain = forum ? "forum" : "sites";
  const target =
    policy.kind === "static-site" ? policy.bucket : policy.application;
  return (
    <Section title={`Independent ${forum ? "forum" : "site"} recovery`}>
      {detail.deployment.recoveryRequired && (
        <Notice>
          <p>
            An administrator can request native inspection and bounded repair of
            this frozen release. Ownership stays locked until the original
            executor has stopped and independent evidence matches the held
            generation. A refused or failed repair keeps the lock.
          </p>
          <p>
            Recovery preserves the failed release and accepted version. It does
            not accept a deployment or reverse a database upgrade.
          </p>
          <CliRecoveryCommand
            label="Copy recovery command"
            command={deliveryCli.contentRecover(
              domain,
              detail.deployment.id,
              detail.environment.generation,
            )}
          />
        </Notice>
      )}
      <Facts>
        <Fact label="Held target" mono>
          {target}
        </Fact>
        <Fact label="Frozen version set" mono>
          {detail.deployment.versionSetRevisionId}
        </Fact>
      </Facts>
      {detail.contentRecoveries.length === 0 ? (
        <State kind="empty">No independent content recovery requested.</State>
      ) : (
        <ul className="intent-list ui-inset">
          {detail.contentRecoveries.map((intent) => (
            <li key={intent.id}>
              <NativeIntentHeading intent={intent} />
              {intent.dispatchBarrier !== null &&
                intent.barrierRestoredAt === null && (
                  <Notice tone="error">
                    Pending producer restoration. The original Activity host
                    must be restored through its exact native journal before
                    dispatch can resume.
                  </Notice>
                )}
              <small className="subline">
                Requested by {intent.requestedBy} ·{" "}
                <Deadline value={intent.createdAt} precision="second" />
              </small>
              <Disclosure title="Frozen recovery operation and native receipts">
                <pre className="receipt-json">
                  {JSON.stringify(
                    {
                      targetKind: intent.targetKind,
                      deploymentId: intent.deploymentId,
                      environmentGeneration:
                        intent.expectedEnvironmentGeneration,
                      snapshotFingerprint: intent.snapshotFingerprint,
                      nativeReceipts: intent.nativeReceipts,
                      dispatchBarrier: intent.dispatchBarrier,
                      barrierRestoredAt: intent.barrierRestoredAt,
                    },
                    null,
                    2,
                  )}
                </pre>
              </Disclosure>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
