import { z } from "zod";

export type MonarchCategory = {
  id: string;
  name: string;
  order: number;
  isSystemCategory: boolean;
  isDisabled: boolean;
  group: {
    id: string;
    name: string;
    type: string;
  };
};

export const MonarchMerchantSchema = z.object({
  id: z.string(),
  name: z.string(),
  transactionsCount: z.number(),
});
export const MonarchTransactionSchema = z.object({
  id: z.string(),
  amount: z.number(),
  pending: z.boolean(),
  date: z.string(),
  hideFromReports: z.boolean(),
  // Old transactions (pre-2025) come back with plaidName: null
  plaidName: z.string().or(z.null().transform(() => "")),
  notes: z.string().or(z.null().transform(() => "")),
  isRecurring: z.boolean(),
  reviewStatus: z.string().or(z.null().transform(() => "")),
  needsReview: z.boolean(),
  isSplitTransaction: z.boolean(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  category: z.object({ id: z.string(), name: z.string() }),
  merchant: MonarchMerchantSchema,
  account: z.object({ id: z.string(), displayName: z.string() }),
  tags: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      color: z.string(),
      order: z.number(),
    }),
  ),
});

export type MonarchTransaction = z.infer<typeof MonarchTransactionSchema>;

export type SeparateDeepPathsResult = {
  amazonTransactions: MonarchTransaction[];
  venmoTransactions: MonarchTransaction[];
  biltTransactions: MonarchTransaction[];
  usaaTransactions: MonarchTransaction[];
  sclTransactions: MonarchTransaction[];
  appleTransactions: MonarchTransaction[];
  costcoTransactions: MonarchTransaction[];
  paystubTransactions: MonarchTransaction[];
  equityTransactions: MonarchTransaction[];
  loanTransactions: MonarchTransaction[];
  brokerageTransactions: MonarchTransaction[];
  regularTransactions: MonarchTransaction[];
};
