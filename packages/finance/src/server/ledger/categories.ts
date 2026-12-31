import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import type { FinancePrismaTx } from "@shepherdjerred/finance/server/prisma-store-types.ts";

const GROUP_NAMES = {
  income: "Income",
  expense: "Expenses",
  transfer: "Transfers",
} as const;

/** The category's id, creating it with the type its name implies. */
export async function resolveCategoryId(
  tx: FinancePrismaTx,
  name: string,
): Promise<string> {
  const type = categoryTypeForName(name);
  const group = await tx.categoryGroup.upsert({
    where: { name: GROUP_NAMES[type] },
    update: {},
    create: { name: GROUP_NAMES[type], type },
  });
  const category = await tx.category.upsert({
    where: { name },
    update: {},
    create: { name, groupId: group.id, type },
  });
  return category.id;
}
