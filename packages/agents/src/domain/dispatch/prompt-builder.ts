export type BuildAssignmentPromptInput = {
  readonly issueIdentifier: string;
  readonly issueTitle: string | null;
  readonly issueDescription: string | null;
  readonly note: string | null;
  readonly resourceLocks: readonly string[];
};

const GUIDANCE_RULE =
  "If you need a decision or clarification from Jerred, post a clear question comment on the Tracker issue and wait — replies in Tracker are routed straight to your session.";

const DELIVERY_RULE =
  "Deliver a ready, green PR via `git-spice` + `ci-driver` and stop for review/merge.";

export function buildAssignmentPrompt(
  input: BuildAssignmentPromptInput,
): string {
  const header =
    input.issueTitle !== null && input.issueTitle.trim().length > 0
      ? `Work on Tracker issue ${input.issueIdentifier}: ${input.issueTitle.trim()}`
      : `Work on Tracker issue ${input.issueIdentifier}.`;

  const sections: string[] = [header];

  if (
    input.issueDescription !== null &&
    input.issueDescription.trim().length > 0
  ) {
    sections.push(`## Description\n${input.issueDescription.trim()}`);
  }

  if (input.note !== null && input.note.trim().length > 0) {
    sections.push(`## Dispatch Note\n${input.note.trim()}`);
  }

  if (input.resourceLocks.length > 0) {
    sections.push(`## Resource Locks\n${input.resourceLocks.join(", ")}`);
  }

  sections.push(`## Rules\n- ${GUIDANCE_RULE}\n- ${DELIVERY_RULE}`);
  return sections.join("\n\n");
}
