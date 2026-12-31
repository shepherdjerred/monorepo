/** Follows merges, so a source keeps feeding the account its history is in. */

import type { Account as PrismaAccount } from "#generated/prisma/client.ts";
import { asJsonRecord } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaTx } from "@shepherdjerred/finance/server/prisma-store-types.ts";

export function mergedIntoId(
  account: Pick<PrismaAccount, "externalRefs">,
): string | null {
  const id = asJsonRecord(account.externalRefs)["mergedInto"];
  return typeof id === "string" ? id : null;
}

export async function followMerge(
  tx: FinancePrismaTx,
  account: PrismaAccount,
): Promise<PrismaAccount> {
  let current = account;
  for (;;) {
    const next = mergedIntoId(current);
    if (next === null) return current;
    const target = await tx.account.findFirst({ where: { id: next } });
    if (target === null) throw new Error(`Merged account is missing: ${next}`);
    current = target;
  }
}
