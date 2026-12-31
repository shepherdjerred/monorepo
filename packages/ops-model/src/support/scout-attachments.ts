import { z } from "zod";
import { CaseIdSchema, EnvironmentSchema } from "./contract.ts";

export const MAX_SCOUT_SCREENSHOT_BYTES = 10 * 1024 * 1024;
export const MAX_SCOUT_SCREENSHOTS = 5;

export type LinkedScoutImage = {
  id: string;
  environment: z.infer<typeof EnvironmentSchema>;
  caseNumber: number;
  requesterId: string;
  size: bigint;
  digest: string;
  contentType: string;
};
export const ScoutScreenshotTypeSchema = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const StageSchema = z.object({ environment: EnvironmentSchema });
export const ScoutAttachmentOwnerSchema = StageSchema.extend({
  requesterId: z.string().regex(/^discord:\d{17,20}$/u),
});

const MetadataSchema = z.object({
  name: z.string().min(1).max(255),
  size: z.int().positive().max(MAX_SCOUT_SCREENSHOT_BYTES),
  contentType: ScoutScreenshotTypeSchema,
});

const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);

export const ScoutAttachmentRefSchema = ScoutAttachmentOwnerSchema.extend({
  id: z.string().min(1).max(512),
});
export const ScoutAttachmentDownloadSchema = ScoutAttachmentRefSchema.extend({
  operator: z.boolean().default(false),
  caseId: CaseIdSchema.optional(),
});
export const ScoutAttachmentDraftSchema = ScoutAttachmentRefSchema.extend({
  id: z.uuid(),
});
export const ScoutAttachmentReserveSchema = ScoutAttachmentDraftSchema.extend({
  ...MetadataSchema.shape,
  digest: DigestSchema,
});
export const ScoutAttachmentStoredSchema = ScoutAttachmentDraftSchema.extend({
  objectKey: z.string().min(1).max(512),
});

export const ScoutDiscordAttachmentSchema = MetadataSchema.extend({
  id: z.string().regex(/^\d{17,20}$/u),
  url: z.httpUrl().max(2048),
}).refine(({ id, url }) => {
  const source = URL.parse(url);
  if (source === null) return false;
  return (
    source.protocol === "https:" &&
    source.username === "" &&
    source.password === "" &&
    source.port === "" &&
    ["cdn.discordapp.com", "media.discordapp.net"].includes(source.hostname) &&
    source.pathname.split("/").at(1) === "attachments" &&
    source.pathname.split("/").at(3) === id
  );
}, "Expected a matching Discord attachment URL");

export const ScoutAttachmentClaimSchema = StageSchema;

export const ScoutAttachmentAttemptSchema = StageSchema.extend({
  objectKey: z.string().min(1).max(512),
  kind: z.enum(["archive", "delete"]),
  attemptId: z.uuid(),
});

export const ScoutAttachmentSettlementSchema =
  ScoutAttachmentAttemptSchema.extend({
    outcome: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("stored"),
        size: MetadataSchema.shape.size,
        digest: DigestSchema,
      }),
      z.object({ status: z.literal("deleted") }),
      z.object({ status: z.literal("retry") }),
      z.object({ status: z.literal("failed") }),
    ]),
  }).refine(
    ({ kind, outcome }) =>
      outcome.status === "retry" ||
      (kind === "archive"
        ? outcome.status !== "deleted"
        : outcome.status === "deleted"),
    "Invalid result for attachment operation",
  );
