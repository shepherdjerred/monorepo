import { Fact, Facts } from "#client/components/facts.tsx";
import { CliRecoveryCommand } from "#client/components/copyable.tsx";
import { Notice } from "#client/components/notices.tsx";
import type {
  Environment,
  ForumBaselineIntent,
  DeploymentDetail,
} from "#shared/contract.ts";
import { NativeIntentHeading } from "./native-intent-heading.tsx";
import { Disclosure, Section, State } from "@shepherdjerred/console-ui";

export function ForumBaselinePanel({
  environment,
  intents,
}: {
  environment: Environment;
  intents: ForumBaselineIntent[];
}) {
  if (environment.serviceId !== "storm-forum") return null;
  const history = intents.filter(
    (intent) => intent.environmentId === environment.id,
  );
  return (
    <Section title="Original forum baseline">
      <p className="ui-section-body">
        An initial upgrade requires independently observed installed XenForo,
        licensed bundle, runtime digest, and completed release Job. This
        read-only baseline preserves original provenance; deployment acceptance
        follows the actual upgrade.
      </p>
      {!history.some((intent) => intent.status === "succeeded") &&
        environment.acceptedVersionSetRevisionId === null && (
          <Notice>
            <p>
              Publish the private bundle descriptor, wait for independent
              qualification, then request an admin baseline with exact original
              image and bundle artifact IDs.
            </p>
            <CliRecoveryCommand
              label="Copy forum baseline commands"
              command={
                "toolkit deploy forum publish --file delivery-bundle.json --machine\n" +
                "toolkit deploy forum baseline --file original-forum-baseline.json --machine"
              }
            />
            <p>
              Expected environment generation:{" "}
              <strong>{environment.generation}</strong>. The baseline request
              uses this generation and a reason.
            </p>
          </Notice>
        )}
      {history.length === 0 ? (
        <State kind="empty">No original baseline requested.</State>
      ) : (
        <ul className="intent-list ui-inset">
          {history.map((intent) => (
            <li key={intent.id}>
              <NativeIntentHeading intent={intent} />
              <p className="mono">
                Image {intent.imageArtifactId}
                <br />
                Licensed bundle {intent.bundleArtifactId}
              </p>
              <Disclosure title="Original native provenance">
                <pre className="receipt-json">
                  {JSON.stringify(
                    {
                      environmentGeneration:
                        intent.expectedEnvironmentGeneration,
                      pipeline: intent.pipelineRevisionId,
                      configuration: intent.configurationRevision,
                      snapshotFingerprint: intent.snapshotFingerprint,
                      workflowId: intent.workflowId,
                      proof: intent.proof,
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

export function FrozenForumBaseline({ detail }: { detail: DeploymentDetail }) {
  const baseline = detail.deployment.forumBaselineSnapshot;
  if (baseline === null) return null;
  return (
    <Section title="Frozen original forum">
      <p className="ui-section-body">
        Pre-upgrade backup uses this independently observed original runtime and
        licensed bundle.
      </p>
      <Facts>
        <Fact label="Installed XenForo">
          {baseline.proof.runtime.xenforoVersion}
        </Fact>
        <Fact label="Original runtime" mono>
          {baseline.proof.runtimeImage}
        </Fact>
        <Fact label="Original bundle" mono>
          {baseline.bundle.digest}
        </Fact>
        <Fact label="Completed release Job" mono>
          {baseline.proof.releaseJob.uid}
        </Fact>
      </Facts>
    </Section>
  );
}
