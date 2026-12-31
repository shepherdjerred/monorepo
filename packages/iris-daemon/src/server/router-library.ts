import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  fetchRemoteArtifacts,
  publishFileToArtifacts,
} from "#src/node/artifacts-client.ts";
import { irisTrpc, requireSession } from "#src/server/router-helpers.ts";

const t = irisTrpc;

export function createLibraryRouter() {
  return t.router({
    list: t.procedure
      .input(
        z.object({
          category: z
            .enum(["all", "visualizer", "image", "document", "media"])
            .default("all"),
          query: z.string().max(120).optional(),
          limit: z.number().int().min(1).max(200).default(80),
        }),
      )
      .query(({ ctx, input }) => {
        const sessionsById = new Map(
          ctx.store.listSessions().map((session) => [session.id, session]),
        );
        return {
          items: ctx.store.library.list({
            category: input.category,
            query: input.query,
            limit: input.limit,
            sessionsById,
          }),
        };
      }),

    artifacts: t.procedure
      .input(
        z
          .object({
            limit: z.number().int().min(1).max(50).default(24),
          })
          .optional(),
      )
      .query(({ ctx, input }) =>
        fetchRemoteArtifacts({
          limit: input?.limit ?? 24,
          token: ctx.config.artifactsToken,
          fixtureMode: ctx.config.fixtureMode,
        }),
      ),

    publishToArtifacts: t.procedure
      .input(
        z.object({
          sessionId: z.string().min(1),
          blobRef: z.string().min(1),
          title: z.string().trim().min(1).max(160).optional(),
          boardSlug: z.string().trim().min(1).max(80).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        requireSession(ctx.store, input.sessionId);
        let filePath: string;
        try {
          filePath = ctx.store.resolveAttachmentPath(
            input.sessionId,
            input.blobRef,
          );
        } catch {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Invalid attachment reference",
          });
        }
        if (!(await Bun.file(filePath).exists())) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Attachment file not found",
          });
        }
        try {
          return await publishFileToArtifacts({
            filePath,
            title: input.title,
            boardSlug: input.boardSlug,
            irisHome: ctx.config.irisHome,
            token: ctx.config.artifactsToken,
            fixtureMode: ctx.config.fixtureMode,
          });
        } catch (error: unknown) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              error instanceof Error
                ? error.message
                : "Failed to publish attachment to Artifacts",
          });
        }
      }),
  });
}
