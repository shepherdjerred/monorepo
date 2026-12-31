/** The parts of Prisma's document and payslip delegates the archive uses. */

import type {
  ArchivedDocument as PrismaArchivedDocument,
  Payslip as PrismaPayslip,
  Prisma,
} from "#generated/prisma/client.ts";

export type ArchivedDocumentFields = {
  readonly kind: string;
  readonly title: string;
  readonly sha256: string;
  readonly mimeType: string;
  readonly sizeBytes: bigint;
  readonly documentDate: Date | null;
  readonly metadata: Prisma.InputJsonValue;
};

export type PayslipKey = Pick<
  PrismaPayslip,
  "employer" | "payDate" | "periodStart" | "periodEnd"
>;

export type PayslipFields = Omit<
  PrismaPayslip,
  keyof PayslipKey | "id" | "createdAt" | "updatedAt" | "lineItems"
> & { readonly lineItems: Prisma.InputJsonValue };

export type DocumentDelegates = {
  readonly archivedDocument: {
    readonly findUnique: (args: {
      readonly where: { readonly storageKey: string };
    }) => Promise<PrismaArchivedDocument | null>;
    readonly findMany: (args: {
      readonly where: { readonly kind: { readonly in: string[] } };
      readonly orderBy: { readonly createdAt: "asc" };
    }) => Promise<PrismaArchivedDocument[]>;
    readonly upsert: (args: {
      readonly where: { readonly storageKey: string };
      readonly update: ArchivedDocumentFields;
      readonly create: ArchivedDocumentFields & {
        readonly storageKey: string;
      };
    }) => Promise<PrismaArchivedDocument>;
  };
  readonly payslip: {
    readonly upsert: (args: {
      readonly where: {
        readonly employer_payDate_periodStart_periodEnd: PayslipKey;
      };
      readonly update: PayslipFields;
      readonly create: PayslipFields & PayslipKey;
    }) => Promise<PrismaPayslip>;
  };
};
