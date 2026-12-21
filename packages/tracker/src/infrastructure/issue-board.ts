import type { MutationContext } from "#application/unit-of-work.ts";
import { identifier, midpoint } from "#domain/issue.ts";
import { audit } from "./issue-repository.ts";

export async function rebalanceColumnOrder(
  context: MutationContext,
  input: {
    teamKey: string;
    column: readonly {
      id: string;
      number: number;
      boardOrder: number;
      revision: number;
    }[];
    leftIndex: number;
    rightIndex: number;
  },
) {
  const { teamKey, column, leftIndex, rightIndex } = input;
  for (const [index, issue] of column.entries()) {
    const rebalanced = await context.db.issue.update({
      where: { id: issue.id },
      data: {
        boardOrder: (index + 1) * 1024,
        revision: { increment: 1 },
      },
    });
    await audit(context, {
      entityType: "issue",
      entityId: issue.id,
      issueId: issue.id,
      issueIdentifier: identifier(teamKey, issue.number),
      action: "board-rebalanced",
      before: { boardOrder: issue.boardOrder, revision: issue.revision },
      after: {
        boardOrder: rebalanced.boardOrder,
        revision: rebalanced.revision,
      },
    });
  }
  return midpoint(
    leftIndex < 0 ? undefined : (leftIndex + 1) * 1024,
    rightIndex >= column.length ? undefined : (rightIndex + 1) * 1024,
  );
}
