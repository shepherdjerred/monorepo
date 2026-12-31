/**
 * Keeps what was read from each imported file. The file itself stays where it
 * is: names, addresses and account numbers on it are not needed here.
 */

import type { ArchivedDocument as PrismaArchivedDocument } from "#generated/prisma/client.ts";
import {
  DocumentRecordsSchema,
  type DocumentRecords,
  latestRecordDate,
  recordsToJson,
  type StoredDocument,
} from "@shepherdjerred/finance/documents/records.ts";
import {
  DOCUMENT_KINDS,
  type DocumentKind,
  DocumentKindSchema,
} from "@shepherdjerred/finance/documents/types.ts";
import type {
  FinancePrismaClient,
  FinancePrismaTx,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { payslipFields, payslipKey } from "./payslip-row.ts";

export type DocumentFile = {
  readonly kind: DocumentKind;
  readonly title: string;
  readonly sha256: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
};

export type DocumentSummary = {
  readonly id: string;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly documentDate: string | null;
  readonly recordCount: number;
  readonly importedAt: string;
};

export type DocumentArchive = {
  /**
   * Stores one file's records, keyed by the file's hash. Importing the same
   * file again replaces them, so a parser fix reaches old files.
   */
  readonly save: (
    file: DocumentFile,
    records: DocumentRecords,
  ) => Promise<{
    readonly status: "imported" | "refreshed";
    readonly document: DocumentSummary;
  }>;
  readonly list: () => Promise<readonly DocumentSummary[]>;
  /** Every document with its records, as `collectDocumentEvidence` takes. */
  readonly load: () => Promise<readonly StoredDocument[]>;
};

function toStored(row: PrismaArchivedDocument): StoredDocument {
  return {
    id: row.id,
    kind: DocumentKindSchema.parse(row.kind),
    title: row.title,
    records: DocumentRecordsSchema.parse(row.metadata),
  };
}

function toSummary(row: PrismaArchivedDocument): DocumentSummary {
  const { id, kind, title, records } = toStored(row);
  return {
    id,
    kind,
    title,
    documentDate: row.documentDate?.toISOString().slice(0, 10) ?? null,
    recordCount: records.items.length,
    importedAt: row.createdAt.toISOString(),
  };
}

async function savePayslips(
  tx: FinancePrismaTx,
  documentId: string,
  records: DocumentRecords,
): Promise<void> {
  if (records.type !== "payslips") return;
  for (const payslip of records.items) {
    const key = payslipKey(payslip);
    const fields = payslipFields(payslip, documentId);
    await tx.payslip.upsert({
      where: { employer_payDate_periodStart_periodEnd: key },
      update: fields,
      create: { ...key, ...fields },
    });
  }
}

export function createDocumentArchive(
  prisma: FinancePrismaClient,
): DocumentArchive {
  const rows = () =>
    prisma.archivedDocument.findMany({
      where: { kind: { in: [...DOCUMENT_KINDS] } },
      orderBy: { createdAt: "asc" },
    });
  return {
    save: (file, records) =>
      prisma.$transaction(async (tx) => {
        const storageKey = `sha256/${file.sha256}`;
        const existing = await tx.archivedDocument.findUnique({
          where: { storageKey },
        });
        const date = latestRecordDate(records);
        const fields = {
          kind: file.kind,
          title: file.title,
          sha256: file.sha256,
          mimeType: file.mimeType,
          sizeBytes: BigInt(file.sizeBytes),
          documentDate: date === null ? null : new Date(date),
          metadata: recordsToJson(records),
        };
        const row = await tx.archivedDocument.upsert({
          where: { storageKey },
          update: fields,
          create: { ...fields, storageKey },
        });
        await savePayslips(tx, row.id, records);
        return {
          status: existing === null ? "imported" : "refreshed",
          document: toSummary(row),
        };
      }),
    async list() {
      const documents = await rows();
      return documents.map((row) => toSummary(row));
    },
    async load() {
      const documents = await rows();
      return documents.map((row) => toStored(row));
    },
  };
}
