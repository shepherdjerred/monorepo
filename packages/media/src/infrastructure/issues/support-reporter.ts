import { InboundSchema } from "@shepherdjerred/ops-model/support/contract.ts";
import { z } from "zod";
import { MediaError, requireOwner } from "#application/errors.ts";
import type { Database } from "#infrastructure/database.ts";
import type {
  MediaSupportIssuesPort,
  ReportSupportIssue,
} from "#server/media/support-routes.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import { IssueSnapshotSchema } from "#shared/issues/contract.ts";
import { captureIssueSnapshot } from "./snapshot.ts";
import type { createMediaSupportAdapter } from "./support-adapter.ts";

const JsonObjectSchema = z.record(z.string(), z.json());
type Adapter = ReturnType<typeof createMediaSupportAdapter>;

async function prepareReport(
  db: Database,
  adapter: Adapter,
  publicOrigin: string,
  input: ReportSupportIssue,
) {
  const { actor, mediaId, request, requestId } = input;
  const requestHash = snapshotHash([
    mediaId,
    request.category,
    request.description,
    request.seasonNumber ?? null,
    request.episodeNumber ?? null,
  ]);
  const scope = { requesterId: actor.id, requestId };
  const lock = JSON.stringify(["media-support-report", actor.id, requestId]);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))`;
    const existing = await tx.mediaSupportReport.findUnique({
      where: { requesterId_requestId: scope },
      select: { id: true, requestHash: true, payload: true },
    });
    if (existing !== null) {
      if (existing.requestHash !== requestHash) {
        throw new MediaError(
          "support_report_conflict",
          "This submission already belongs to a different report",
          409,
        );
      }
      return existing;
    }

    const id = crypto.randomUUID();
    const snapshot = await captureIssueSnapshot(tx, { mediaId, ...request });
    const { body: _reportText, ...payload } = adapter.prepareReport({
      actor,
      target: snapshot.target,
      request,
      requestId,
      diagnosticRef: new URL(
        `/api/v1/admin/support/diagnostics/${id}`,
        publicOrigin,
      ).href,
    });
    return tx.mediaSupportReport.create({
      data: {
        id,
        ...scope,
        requestHash,
        payload: JsonObjectSchema.parse(payload),
        snapshot: JsonObjectSchema.parse(snapshot),
      },
      select: { id: true, payload: true },
    });
  });
}

/** Commit the report-time evidence before calling Support. Retries reuse that payload. */
export function createMediaSupportReporter(
  db: Database,
  adapter: Adapter,
  publicOrigin: string,
): MediaSupportIssuesPort {
  return {
    report: async (input) => {
      const { id, payload } = await prepareReport(
        db,
        adapter,
        publicOrigin,
        input,
      );
      const receipt = await adapter.ingest(
        InboundSchema.parse({
          ...JsonObjectSchema.parse(payload),
          body: input.request.description,
        }),
      );
      await db.mediaSupportReport.updateMany({
        where: { id, caseId: null },
        data: { caseId: receipt.id },
      });
      return receipt;
    },
    history: (actor) => adapter.history(actor),
    get: (actor, id) => adapter.get(actor, id),
    diagnostics: async (actor, id) => {
      requireOwner(actor);
      const report = await db.mediaSupportReport.findUnique({
        where: { id },
        select: {
          caseId: true,
          requesterId: true,
          requestId: true,
          snapshot: true,
        },
      });
      if (
        report === null ||
        (report.caseId === null &&
          (await adapter.findReceipt(report.requesterId, report.requestId)) ===
            null)
      ) {
        throw new MediaError(
          "support_diagnostics_not_found",
          "Support diagnostics not found",
          404,
        );
      }
      if (report.caseId !== null)
        await adapter.get({ id: report.requesterId }, report.caseId);
      return IssueSnapshotSchema.parse(report.snapshot);
    },
  };
}
