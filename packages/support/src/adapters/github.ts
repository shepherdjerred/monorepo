import { z } from "zod";
import {
  InboundSchema,
  type Environment,
  type Inbound,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  isExternalGitHubUser,
  scoutIssueUrl,
  SCOUT_SUPPORT_LABEL,
  SCOUT_SUPPORT_REPOSITORY,
} from "@shepherdjerred/ops-model/support/github.ts";
const MAX_BODY_LENGTH = 8000;

const IdentitySchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1).max(120),
  type: z.string(),
});
const LabelSchema = z.object({ name: z.string() });
const IssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().trim().min(1),
  body: z.string().nullable(),
  user: IdentitySchema,
  author_association: z.string(),
  labels: z.array(LabelSchema),
  pull_request: z.unknown().optional(),
});
const CommentSchema = z.object({
  id: z.number().int().positive(),
  body: z.string().trim().min(1),
  user: IdentitySchema,
  author_association: z.string(),
});
const RepositorySchema = z.object({
  full_name: z.string(),
  private: z.literal(false),
  visibility: z.literal("public").optional(),
});
const EnvelopeSchema = z.object({
  repository: RepositorySchema,
  issue: IssueSchema,
});
const IssueEventSchema = EnvelopeSchema.extend({
  action: z.enum(["opened", "labeled"]),
  label: LabelSchema.optional(),
});
const CommentEventSchema = EnvelopeSchema.extend({
  action: z.literal("created"),
  comment: CommentSchema,
});

type PublicEntry = {
  readonly issue: z.infer<typeof IssueSchema>;
  readonly entryId: string;
  readonly author: string;
  readonly body: string | null;
};

function eligibleIssue(event: z.infer<typeof EnvelopeSchema>): boolean {
  const { issue, repository } = event;
  return (
    repository.full_name.toLowerCase() === SCOUT_SUPPORT_REPOSITORY &&
    issue.pull_request === undefined &&
    issue.labels.some((entry) => entry.name === SCOUT_SUPPORT_LABEL) &&
    isExternalGitHubUser(issue.user, issue.author_association)
  );
}

function boundBody(
  body: string | null,
  title: string,
  issueUrl: string,
): string {
  const trimmed = body?.trim() ?? "";
  const text = trimmed.length > 0 ? trimmed : title;
  if (text.length <= MAX_BODY_LENGTH) return text;
  const more = `\n\nRead the full entry at ${issueUrl}.`;
  return text.slice(0, MAX_BODY_LENGTH - more.length).toWellFormed() + more;
}

function openingEntry(payload: unknown): PublicEntry | null {
  const event = IssueEventSchema.safeParse(payload).data;
  if (event === undefined || !eligibleIssue(event)) return null;
  if (event.action === "labeled" && event.label?.name !== SCOUT_SUPPORT_LABEL)
    return null;
  return {
    issue: event.issue,
    entryId: "opened",
    author: event.issue.user.login,
    body: event.issue.body,
  };
}

function commentEntry(payload: unknown): PublicEntry | null {
  const event = CommentEventSchema.safeParse(payload).data;
  if (event === undefined || !eligibleIssue(event)) return null;
  const { comment } = event;
  if (!isExternalGitHubUser(comment.user, comment.author_association))
    return null;
  return {
    issue: event.issue,
    entryId: `comment:${String(comment.id)}`,
    author: comment.user.login,
    body: comment.body,
  };
}

/**
 * Adapt a trusted GitHub webhook payload after the caller authenticates its
 * source. Stable object identifiers deduplicate both webhook redeliveries and
 * an opening event followed by relabeling. Only created public content enters
 * Support, and the adapter has no GitHub write path.
 */
export function mapGitHubSupportEvent(input: {
  readonly event: string;
  readonly payload: unknown;
  readonly environment: Environment;
}): Inbound | null {
  const entry =
    input.event === "issues"
      ? openingEntry(input.payload)
      : input.event === "issue_comment"
        ? commentEntry(input.payload)
        : null;
  if (entry === null) return null;
  const { issue, entryId, author, body } = entry;
  const conversationId = scoutIssueUrl(issue.number);
  const title = issue.title.slice(0, 120).toWellFormed().trim();
  return InboundSchema.parse({
    product: "scout",
    channel: "github-issue",
    environment: input.environment,
    eventId: `github:${SCOUT_SUPPORT_REPOSITORY}:${String(issue.number)}:${entryId}`,
    conversationId,
    requesterId: `github:user:${String(issue.user.id)}`,
    requester: issue.user.login,
    author,
    title,
    body: boundBody(body, issue.title, conversationId),
  });
}
