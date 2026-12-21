import type { CiStep } from "#src/pipeline/model.ts";
import { stackReceiptName } from "@shepherdjerred/ops-model/merge-stack.ts";
import { SHALLOW_HISTORY_DEPTH } from "#src/pipeline/git-history.ts";
import { GATE_TIER } from "#src/pipeline/tiers.ts";

export type StackVerification = {
  readonly base: string;
  readonly members: readonly { pr: number; headSha: string }[];
};

/** A successful top check must contain every frozen parent and main. Fail
 * closed when a force push or an incomplete checkout breaks that proof. */
export function stackBaseCommands(stack: StackVerification): string[] {
  const heads = stack.members.map((member) => member.headSha);
  const chain = [stack.base, ...heads];
  const tip = heads.at(-1);
  if (
    tip === undefined ||
    heads.length < 2 ||
    heads.length > 15 ||
    !chain.every((sha) => /^[a-f0-9]{40}$/u.test(sha))
  ) {
    throw new Error("Invalid stack commit chain");
  }
  return [
    'test "$(git rev-parse HEAD)" = ' + tip,
    "git fetch --no-tags --depth=" +
      String(SHALLOW_HISTORY_DEPTH) +
      ' origin "$CI_COMMIT_SHA"',
    ...heads.map(
      (head, index) =>
        "git merge-base --is-ancestor " + String(chain[index]) + " " + head,
    ),
    "export CI_CHANGED_BASE=" + stack.base,
  ];
}

/** Expose an immutable receipt through Woodpecker's workflow list, without
 * a second checkout, any secret, or a second execution of the test graph. */
export function stackReceipt(stack: StackVerification, image: string): CiStep {
  return {
    key: stackReceiptName(stack.base, stack.members),
    label: "verified cumulative stack",
    dependsOn: ["verify"],
    image,
    skipClone: true,
    commands: ["echo 'Cumulative stack verification passed'"],
    timeoutMinutes: 1,
    resources: GATE_TIER,
  };
}
