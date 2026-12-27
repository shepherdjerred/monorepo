import { Link } from "@tanstack/react-router";
import { CopyButton } from "@shepherdjerred/console-ui";
import { Fact, Facts } from "./facts.tsx";

/**
 * An identifier someone pastes into another tool, such as a Kubernetes Job
 * name or UID: shown whole, selectable as one value, with console-ui's
 * `CopyButton`, which says whether the copy worked.
 */
export function CopyableIdentifier({
  label,
  value,
}: {
  /** What the value is, so the button's name says what it copies. */
  label: string;
  value: string;
}) {
  return (
    <span className="copyable">
      <code className="mono copyable-value">{value}</code>
      <CopyButton text={value} label={`Copy ${label} ${value}`} />
    </span>
  );
}

/** Labelled identifiers to paste elsewhere, as facts; nothing when there are none. */
export function CopyableFacts({
  items,
}: {
  items: readonly { label: string; value: string }[];
}) {
  if (items.length === 0) return null;
  return (
    <Facts>
      {items.map((item) => (
        <Fact key={item.label} label={item.label}>
          <CopyableIdentifier label={item.label} value={item.value} />
        </Fact>
      ))}
    </Facts>
  );
}

/** Read-only `toolkit deploy` CLI command builders for approval and recovery views. */
export const deliveryCli = {
  approve: (deploymentId: string, override = false): string =>
    `toolkit deploy approve ${deploymentId}${override ? " --override" : ""} --reason "Reviewed release"`,
  approvePlan: (deploymentId: string): string =>
    `toolkit deploy approve-plan ${deploymentId} --reason "Reviewed saved plan"`,
  recover: (deploymentId: string, generation: number): string =>
    `toolkit deploy recover ${deploymentId} --expected-generation ${String(generation)} --reason "Inspect the target and settle ownership" --machine`,
  platformRecover: (deploymentId: string, generation: number): string =>
    `toolkit deploy platform recover ${deploymentId} --machine --expected-generation ${String(generation)} --reason "Inspect and settle the frozen platform operation"`,
  contentRecover: (
    domain: "forum" | "sites",
    deploymentId: string,
    generation: number,
  ): string =>
    `toolkit deploy ${domain} recover ${deploymentId} --machine --expected-generation ${String(generation)} --reason "Inspect and settle the exact frozen release under retained ownership"`,
  recoveryIntent: (intentId: string): string =>
    `toolkit deploy recovery ${intentId}`,
};

/**
 * Read-only copyable CLI command strip for approval and recovery views.
 * Never performs mutations directly (`copy_cli_only`).
 */
export function CliRecoveryCommand({
  label,
  command,
  heading,
}: {
  readonly label: string;
  readonly command: string;
  readonly heading?: string;
}) {
  return (
    <div className="cli-command-strip">
      {heading !== undefined && (
        <p className="cli-command-heading ui-muted">{heading}</p>
      )}
      <div className="cli-command-row">
        <pre className="command">
          <code>{command}</code>
        </pre>
        <CopyButton text={command} label={label} />
      </div>
    </div>
  );
}

/** Recovery guidance + copyable CLI command for a locked deployment. */
export function RecoveryLockGuidance({
  deploymentId,
  generation,
  intent,
}: {
  readonly deploymentId: string;
  readonly generation: number;
  readonly intent: {
    readonly id: string;
    readonly sequence: number;
    readonly outcome: string;
  } | null;
}) {
  const command =
    intent === null
      ? deliveryCli.recover(deploymentId, generation)
      : deliveryCli.recoveryIntent(intent.id);
  return (
    <>
      <p>
        Operator recovery is required. A change may still be running outside
        Delivery. It must be checked before this environment unlocks.
      </p>
      <p>
        {intent === null ? (
          "No inspection has been requested yet: an administrator requests a recovery intent, and the lock holds until an independent reader settles it."
        ) : (
          <>
            <Link to="/recovery-intents/$" params={{ _splat: intent.id }}>
              Recovery intent {intent.sequence}
            </Link>{" "}
            is {intent.outcome.replaceAll("_", " ")}; the lock holds until it is
            settled.
          </>
        )}
      </p>
      <CliRecoveryCommand
        heading="Recover via CLI"
        label="Copy recovery command"
        command={command}
      />
    </>
  );
}
