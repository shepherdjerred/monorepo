import { rootInstallWithoutHooks } from "#activities/bot-clone.ts";
import { generatedTextPaths } from "#activities/scout/scout-generated-preflight.ts";
import type { GitCommandRunner } from "#activities/scout/scout-season-refresh-git.ts";
import {
  applyRemediationChanges,
  assertRemediationContents,
  collectRemediationChanges,
  RemediationRefusedError,
  type RemediationChange,
} from "./checkout-changes.ts";
import {
  createRemediationCheckout,
  type RemediationCheckout,
  type RemediationCommands,
} from "./checkouts.ts";
import {
  formatRemediationFiles,
  isolatedRemediationCommandEnv,
} from "./codex-pr-remediation-git.ts";

type CheckSpec<TVerification> = {
  callSite: string;
  autoMerge: boolean;
  formatFiles?: boolean;
  isAllowedPath: (path: string) => boolean;
  verifyAndFilter: (
    repoDir: string,
    changedFiles: string[],
    context: { signal: AbortSignal; commandRunner: GitCommandRunner },
  ) => Promise<TVerification>;
};

/**
 * Install the formatter, write the changes, then format them. The install
 * comes first, so the formatter and its settings are those of the original
 * commit whatever the changes contain.
 */
async function applyFormatted(
  checkout: RemediationCheckout,
  commands: RemediationCommands,
  changes: readonly RemediationChange[],
  formatFiles: boolean,
): Promise<void> {
  const changedFiles = changes.map((change) => change.path);
  if (!formatFiles || generatedTextPaths(changedFiles).length === 0) {
    await applyRemediationChanges(checkout.repoDir, changes);
    return;
  }
  const install = (
    command: string[],
    options: { cwd: string; env?: Record<string, string | undefined> },
  ): Promise<string> =>
    commands.commandRunner(command, {
      cwd: options.cwd,
      env: isolatedRemediationCommandEnv(options.env, commands.sourceEnv),
    });
  await rootInstallWithoutHooks(checkout.repoDir, install);
  await applyRemediationChanges(checkout.repoDir, changes);
  await formatRemediationFiles({
    repoDir: checkout.repoDir,
    changedFiles,
    commandRunner: checkout.run,
  });
}

/**
 * Take the allowed file changes out of the agent's checkout, then format and
 * verify them in a new checkout of the same commit. The result holds the
 * contents as they were before the verification ran.
 */
export async function checkAgentChanges<
  TVerification extends { verifiedFiles: string[] },
>(
  input: RemediationCommands & {
    agentRepoDir: string;
    repoUrl: string;
    baseSha: string;
    spec: CheckSpec<TVerification>;
    signal: AbortSignal;
  },
): Promise<{
  verification: TVerification;
  changes: RemediationChange[];
}> {
  input.signal.throwIfAborted();
  const { isAllowedPath } = input.spec;
  const checkout = await createRemediationCheckout({
    ...input,
    label: "check",
  });
  const { repoDir } = checkout;
  const proposed = await collectRemediationChanges({
    trusted: checkout,
    workTree: input.agentRepoDir,
    isAllowedPath,
  });
  if (proposed.ignoredPaths.length > 0) {
    console.warn(
      JSON.stringify({
        level: "warning",
        component: input.spec.callSite,
        msg: "Remediation left out changes to files it may not edit",
        count: proposed.ignoredPaths.length,
        paths: proposed.ignoredPaths.slice(0, 20),
      }),
    );
  }
  const deletion = proposed.changes.find(
    ({ content }) => content === undefined,
  );
  if (deletion !== undefined && input.spec.autoMerge) {
    throw new RemediationRefusedError(
      deletion.path,
      "it was deleted, and this job can merge its own PR",
    );
  }
  await applyFormatted(
    checkout,
    input,
    proposed.changes,
    input.spec.formatFiles ?? true,
  );
  input.signal.throwIfAborted();
  const formatted = await collectRemediationChanges({
    trusted: checkout,
    workTree: repoDir,
    isAllowedPath,
  });
  const proposedPaths = new Set(proposed.changes.map((change) => change.path));
  const unexpected = [
    ...formatted.ignoredPaths,
    ...formatted.changes.map((change) => change.path),
  ].find((path) => !proposedPaths.has(path));
  if (unexpected !== undefined) {
    throw new RemediationRefusedError(
      unexpected,
      "it changed although the proposal does not contain it",
    );
  }

  const verification = await input.spec.verifyAndFilter(
    repoDir,
    formatted.changes.map((change) => change.path),
    { signal: input.signal, commandRunner: checkout.run },
  );
  input.signal.throwIfAborted();
  const verified = new Set(verification.verifiedFiles);
  const changes = formatted.changes.filter((change) =>
    verified.has(change.path),
  );
  if (changes.length !== verified.size) {
    throw new Error("Verification returned a file that was not changed");
  }
  await assertRemediationContents(checkout, repoDir, changes);
  return { verification, changes };
}
