import { products } from "@shepherdjerred/finance/engine/benefits/catalog.ts";
import type {
  Decision,
  Setting,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { TRPCError } from "@trpc/server";
import type {
  FinancePrismaClient,
  FinancePrismaTx,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { formatFullDate } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  lockAccount,
  lockTransactions,
} from "@shepherdjerred/finance/server/row-lock.ts";
import { readProfile, writeProfile, type Profile } from "./profiles.ts";
import { report } from "./report.ts";

function invalid(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

function validateSettings(settings: Setting) {
  const id = settings.productId;
  if (id !== undefined && id !== "none" && !products.some((p) => p.id === id))
    invalid("Choose a valid product.");
}

function validatePerk(perkId: string, settings: Setting) {
  if (
    perkId === "fee" ||
    settings.custom?.some((p) => p.id === perkId) === true
  )
    return;
  const selected = settings.productId;
  const valid = products.some(
    (p) =>
      (selected === undefined ||
        selected === p.id ||
        (selected === "prime-visa" && p.id === "amazon-prime")) &&
      p.perks.some((perk) => perk.id === perkId),
  );
  if (!valid) invalid("Choose a valid benefit.");
}

async function validateDecision(
  tx: FinancePrismaTx,
  accountId: string,
  d: Decision,
  { today, profile }: { today: string; profile: Profile },
) {
  const { action, perkId, transactionId, creditId } = d;
  validatePerk(perkId, profile.settings);
  if (action === "use") {
    if (
      perkId === "fee" ||
      transactionId !== undefined ||
      creditId !== undefined ||
      d.date === undefined ||
      d.date > today
    )
      invalid("Record usage on or before today.");
    return;
  }
  if (
    transactionId === undefined ||
    (action === "link") !== (creditId !== undefined) ||
    d.date !== undefined ||
    d.amount !== undefined
  )
    invalid("Choose the transaction to review.");
  const ids =
    creditId === undefined ? [transactionId] : [transactionId, creditId];
  await validateRows(tx, accountId, d, ids);
  checkConflict(profile, d, ids);
}

function sharedCharge(statement: string, merchant: string) {
  return products.some(
    (p) =>
      p.shared === true &&
      (p.fee?.test(statement) === true || p.fee?.test(merchant) === true),
  );
}

function checkAmount(d: Decision, id: string, amount: bigint) {
  if (
    d.action === "link" &&
    (d.perkId === "fee" ||
      (id === d.transactionId ? amount >= 0n : amount <= 0n))
  )
    invalid("Link a purchase to a positive credit.");
  if (d.perkId === "fee" && d.action === "confirm" && amount >= 0n)
    invalid("Choose a fee charge.");
}

async function validateRows(
  tx: FinancePrismaTx,
  accountId: string,
  decision: Decision,
  ids: string[],
) {
  const { action, perkId } = decision;
  const entries = await lockTransactions(tx, ids);
  for (const id of ids) {
    const row = entries.get(id);
    if (
      row === undefined ||
      row.isHidden ||
      row.pending ||
      row.parentTransactionId !== null
    )
      invalid("Choose a visible, posted transaction.");
    if (
      row.accountId !== accountId &&
      !(
        perkId === "fee" &&
        action === "reject" &&
        sharedCharge(row.originalStatement ?? "", row.merchantName)
      )
    )
      invalid("Choose a transaction from this account.");
    checkAmount(decision, id, row.amountCents);
  }
}

function checkConflict(
  profile: Profile,
  { perkId, action }: Decision,
  ids: string[],
) {
  const conflict = profile.decisions.some(
    (old) =>
      (old.perkId === perkId ||
        (old.action !== "reject" && action !== "reject")) &&
      ids.some((id) => old.transactionId === id || old.creditId === id),
  );
  if (conflict)
    throw new TRPCError({
      code: "CONFLICT",
      message: "Undo the existing decision for this transaction first.",
    });
}

export function createBenefitStore(db: FinancePrismaClient, today: () => Date) {
  async function edit(
    accountId: string,
    action: string,
    change: (
      tx: FinancePrismaTx,
      profile: Profile,
    ) => Promise<Profile> | Profile,
  ) {
    await db.$transaction(async (tx) => {
      const account = await lockAccount(tx, accountId);
      if (account === null || account.status === "excluded")
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Account unavailable.",
        });
      const before = readProfile(
        await tx.benefitProfile.findUnique({ where: { accountId } }),
      );
      await writeProfile(tx, accountId, {
        before,
        after: await change(tx, before),
        action,
      });
    });
  }
  return {
    overview: (year?: number, membership?: boolean) =>
      report(db, today(), year, membership),
    save: (accountId: string, settings: Setting) =>
      edit(accountId, "benefits.save", (_tx, before) => {
        validateSettings(settings);
        return { ...before, settings };
      }),
    decide: (accountId: string, input: Omit<Decision, "id">) =>
      edit(accountId, "benefits.decide", async (tx, before) => {
        const decision = { ...input, id: crypto.randomUUID() };
        await validateDecision(tx, accountId, decision, {
          today: formatFullDate(today()),
          profile: before,
        });
        return { ...before, decisions: [...before.decisions, decision] };
      }),
    undo: (accountId: string, id: string) =>
      edit(accountId, "benefits.undo", (_tx, before) => {
        const decisions = before.decisions.filter((d) => d.id !== id);
        if (decisions.length === before.decisions.length)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Decision no longer exists.",
          });
        return { ...before, decisions };
      }),
  };
}
