import {
  identify,
  products,
} from "@shepherdjerred/finance/engine/benefits/catalog.ts";
import {
  feeEvidence,
  summarize,
} from "@shepherdjerred/finance/engine/benefits/summary.ts";
import type {
  BenefitAccount,
  Entry,
  Overview,
  Product,
  Setting,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { TRPCError } from "@trpc/server";
import { LIVE_BALANCE_DAYS } from "@shepherdjerred/finance/server/ledger/source-health.ts";
import { formatFullDate } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  PrismaAccountWithConnection,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { readProfile, type Profile } from "./profiles.ts";

function describe(
  row: PrismaAccountWithConnection,
  today: Date,
): BenefitAccount {
  return {
    id: row.id,
    name: row.name,
    institution: row.institutionName ?? "",
    type: row.type,
    closed: row.status === "closed",
    stale:
      row.connection?.status !== "active" ||
      row.lastSyncedAt === null ||
      today.getTime() - row.lastSyncedAt.getTime() >
        LIVE_BALANCE_DAYS * 86_400_000,
  };
}

function selectProduct(
  account: BenefitAccount,
  settings: Setting,
  entries: Entry[],
): Product | undefined {
  const id = settings.productId;
  if (id === undefined) return identify(account, entries);
  if (id === "none") return undefined;
  const product = products.find((p) => p.id === id);
  if (product === undefined) throw new Error("Missing benefit product " + id);
  return product;
}

function withCustom(
  account: BenefitAccount,
  selected: Product | undefined,
  settings: Setting,
): Product {
  const base: Product = selected ?? {
    id: "none",
    name: account.name,
    url: "",
    checked: "",
    price: null,
    billing: "year",
    perks: [],
  };
  return { ...base, perks: [...base.perks, ...(settings.custom ?? [])] };
}

type Owner = {
  account: BenefitAccount;
  profile: Profile;
  product: Product;
  entries: Entry[];
};

function assignMembership(
  primary: Owner,
  candidates: Owner[],
  membership: Product,
  fee: RegExp,
) {
  if (primary.product.id === "prime-visa") {
    primary.product = {
      ...primary.product,
      name: primary.product.name + " + Prime membership",
      price: membership.price,
      fee,
      perks: [...primary.product.perks, ...membership.perks],
    };
  }
  for (const owner of candidates) {
    if (owner !== primary) {
      const { fee: _fee, ...rest } = owner.product;
      owner.product = { ...rest, price: null };
    }
  }
}

function membershipOwners(owners: Owner[], id: string) {
  const candidates = owners.filter((o) => o.product.id === id);
  if (id === "amazon-prime" && candidates.length === 0)
    return owners.filter((o) => o.product.id === "prime-visa").slice(0, 1);
  return candidates;
}

function reservedTransactions(owners: Owner[]) {
  return new Set(
    owners.flatMap((o) =>
      o.profile.decisions.flatMap((d) =>
        d.action === "reject" || d.transactionId === undefined
          ? []
          : [d.transactionId],
      ),
    ),
  );
}

/** Allocate a shared subscription once, even if another card pays for it. */
function attachMemberships(owners: Owner[], entries: Entry[]) {
  const allocated = reservedTransactions(owners);
  for (const membership of products.filter((p) => p.shared === true)) {
    const fee = membership.fee;
    if (fee === undefined) continue;
    const candidates = membershipOwners(owners, membership.id);
    const charges = entries.filter(
      (e) =>
        !allocated.has(e.id) && (fee.test(e.statement) || fee.test(e.merchant)),
    );
    const primary =
      candidates.find((o) =>
        charges.some((c) => c.accountId === o.account.id),
      ) ?? candidates[0];
    if (primary === undefined) continue;
    const accepted = charges.filter(
      (c) =>
        !primary.profile.decisions.some(
          (d) =>
            d.perkId === "fee" &&
            d.action === "reject" &&
            d.transactionId === c.id,
        ),
    );
    if (accepted.length === 0) continue;
    assignMembership(primary, candidates, membership, fee);
    transferCharges(owners, primary, accepted, allocated);
  }
}

function transferCharges(
  owners: Owner[],
  primary: Owner,
  accepted: Entry[],
  allocated: Set<string>,
) {
  for (const charge of accepted) {
    allocated.add(charge.id);
    if (charge.accountId === primary.account.id) continue;
    const payer = owners.find((o) => o.account.id === charge.accountId);
    if (payer !== undefined) {
      payer.entries = payer.entries.filter((row) => row.id !== charge.id);
    }
    primary.entries.push(charge);
  }
}

async function loadOwners(
  db: FinancePrismaClient,
  day: Date,
  year: number,
  { gte, withReceipts }: { gte: Date; withReceipts: boolean },
) {
  const lte = new Date(Math.min(day.getTime(), Date.UTC(year + 2, 0, 1)));
  const where = {
    isHidden: false,
    parentTransactionId: null,
    account: { status: { not: "excluded" } },
  } as const;
  const ledgerQuery = {
    where: { ...where, date: { gte, lte }, pending: false },
    select: {
      id: true,
      accountId: true,
      date: true,
      amountCents: true,
      pending: true,
      merchantName: true,
      originalStatement: true,
    },
  } satisfies Prisma.TransactionFindManyArgs;
  const receiptQuery = {
    where: { receivedAt: { gte, lte } },
    select: { transactionId: true, subject: true },
  } satisfies Prisma.FinanceEmailRefFindManyArgs;
  const [accounts, stored, rows, first, emails] = await Promise.all([
    db.account.findMany({
      include: { connection: true },
      orderBy: { name: "asc" },
    }),
    db.benefitProfile.findMany(),
    db.transaction.findMany(ledgerQuery),
    db.transaction.findFirst({ where, orderBy: { date: "asc" } }),
    withReceipts ? db.financeEmailRef.findMany(receiptQuery) : [],
  ]);
  const receipts = new Map<string, string>();
  for (const email of emails) {
    if (email.transactionId !== null)
      receipts.set(
        email.transactionId,
        [receipts.get(email.transactionId), email.subject].join(" ").trim(),
      );
  }
  const entries: Entry[] = rows
    .filter((row) => !row.pending)
    .map((row) => {
      const amount = Number(row.amountCents);
      if (!Number.isSafeInteger(amount))
        throw new TypeError("Benefit amount outside integer range");
      return {
        id: row.id,
        accountId: row.accountId,
        amount,
        date: formatFullDate(row.date),
        merchant: row.merchantName,
        statement: row.originalStatement ?? "",
        receipt: receipts.get(row.id) ?? "",
      };
    });
  const profiles = new Map(
    stored.map((row) => [row.accountId, readProfile(row)]),
  );
  const groups = Map.groupBy(entries, (e) => e.accountId);
  const owners = accounts
    .filter(
      (row) =>
        row.status !== "excluded" &&
        row.type !== "vehicle" &&
        row.type !== "real_estate",
    )
    .map((row) => {
      const account = describe(row, day);
      const own = groups.get(row.id) ?? [];
      const profile = profiles.get(row.id) ?? readProfile(null);
      const product = withCustom(
        account,
        selectProduct(account, profile.settings, own),
        profile.settings,
      );
      return { account, profile, product, entries: own };
    });
  attachMemberships(owners, entries);

  return { owners, first };
}

/** Reuse fee matching, waivers and shared membership allocation in Bills. */
export async function billFees(
  db: FinancePrismaClient,
  day: Date,
  start: Date,
) {
  const year = day.getUTCFullYear();
  const { owners } = await loadOwners(db, day, year, {
    gte: start,
    withReceipts: false,
  });
  return owners.flatMap(({ account, product, profile, entries }) => {
    if (
      product.fee === undefined &&
      !profile.decisions.some((d) => d.perkId === "fee")
    )
      return [];
    const item = summarize({
      account,
      product: { ...product, perks: [] },
      ...profile,
      entries,
      today: formatFullDate(day),
      year,
      membership: false,
    });
    const fees = entries.filter(
      (e) => feeEvidence(e, product, profile.decisions) !== null,
    );
    return [{ item, fees }];
  });
}

export async function report(
  db: FinancePrismaClient,
  day: Date,
  wanted?: number,
  membership = false,
): Promise<Overview> {
  const today = formatFullDate(day);
  const current = day.getUTCFullYear();
  const year = wanted ?? current;
  if (year > current)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a year with posted transactions.",
    });
  // Include the multi-year travel application window and delayed reimbursements.
  const { owners, first } = await loadOwners(db, day, year, {
    gte: new Date(Date.UTC(year - 5, 0, 1)),
    withReceipts: true,
  });
  const summaries = owners.map(
    ({ account, product, entries: own, profile }) => {
      const item = summarize({
        account,
        product,
        entries: own,
        ...profile,
        today,
        year,
        membership,
      });
      if (product.id === "none") {
        item.productId = null;
        item.url = null;
      }
      return item;
    },
  );
  let firstYear = first?.date.getUTCFullYear() ?? current;
  for (const item of summaries) {
    for (const d of item.decisions) {
      if (d.date !== undefined)
        firstYear = Math.min(firstYear, Number(d.date.slice(0, 4)));
    }
  }
  return {
    today,
    year,
    firstYear,
    accounts: summaries,
    products: products.map(({ id, name }) => ({ id, name })),
  };
}
