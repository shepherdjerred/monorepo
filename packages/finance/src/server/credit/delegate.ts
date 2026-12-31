import type {
  CreditBureau,
  CreditScore as PrismaCreditScore,
  CreditScoreOrigin,
} from "#generated/prisma/client.ts";

type ScoreFields = {
  readonly bureau: CreditBureau;
  readonly model: string;
  readonly score: bigint;
  readonly asOfDate: Date;
  readonly sourceName: string | null;
};

export type CreditScoreDelegate = {
  readonly findMany: (args: {
    readonly orderBy: {
      readonly asOfDate?: "asc" | "desc";
      readonly createdAt?: "asc" | "desc";
    }[];
  }) => Promise<PrismaCreditScore[]>;
  readonly findUnique: (args: {
    readonly where: { readonly id: string };
  }) => Promise<PrismaCreditScore | null>;
  readonly create: (args: {
    readonly data: ScoreFields & { readonly origin: CreditScoreOrigin };
  }) => Promise<PrismaCreditScore>;
  readonly update: (args: {
    readonly where: { readonly id: string };
    readonly data: ScoreFields;
  }) => Promise<PrismaCreditScore>;
  readonly delete: (args: {
    readonly where: { readonly id: string };
  }) => Promise<PrismaCreditScore>;
};
