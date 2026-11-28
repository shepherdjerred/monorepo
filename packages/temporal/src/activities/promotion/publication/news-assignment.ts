import type { StormNewsAssignment } from "#shared/promotion/news.ts";
import {
  promotionNeedsNews,
  type PromotionRunInput,
  type PromotionState,
  type PromotionTarget,
} from "#shared/promotion/model.ts";
import { readApprovedStormNews } from "#activities/promotion/news/store.ts";
import { promotionContent } from "#activities/promotion/manifest.ts";

export type ApprovedPromotionNews = {
  assignment: StormNewsAssignment;
  body: string;
  title?: string;
};

export async function preparePromotionNews(
  input: PromotionRunInput,
  target: PromotionTarget,
  state: PromotionState,
) {
  const needsNews = promotionNeedsNews(target);
  if (input.news === undefined)
    return needsNews && input.mode === "run"
      ? {
          result: {
            targetId: target.id,
            status: "blocked" as const,
            summary: "This destination requires an approved news revision",
          },
        }
      : {};
  if (!needsNews || input.mode !== "run")
    throw new Error(
      "Approved news requires an assigned news or listing edit run",
    );
  const assignment = input.news;
  const approvedNews = {
    ...(await readApprovedStormNews(assignment, target.id)),
    assignment,
  };
  const prior = state.attempts.find(
    (attempt) =>
      attempt.newsAssignmentId === assignment.occurrenceId &&
      attempt.status !== "no-action",
  );
  if (prior?.status === "verified" && prior.receiptUrl !== null)
    return {
      result: {
        targetId: target.id,
        status: "verified" as const,
        summary: "Approved news was already verified",
        receiptUrl: prior.receiptUrl,
      },
    };
  if (prior !== undefined)
    return {
      result: {
        targetId: target.id,
        status: "blocked" as const,
        summary:
          "The approved news already has a prior submission requiring review",
      },
    };
  return { approvedNews };
}

type ContentAssignment = {
  target: PromotionTarget;
  approvedNews?: ApprovedPromotionNews;
  replyAssignment?: {
    content: string;
    beforeMutation: () => Promise<void>;
    beforeRedditNavigation?: (() => Promise<void>) | undefined;
  };
};

export async function assignmentContent(input: ContentAssignment) {
  if (input.approvedNews !== undefined) {
    const { title, body } = input.approvedNews;
    return title === undefined ? body : `Assigned title: ${title}\n\n${body}`;
  }
  return promotionNeedsNews(input.target)
    ? "No news copy is assigned. Inspect the target or reconcile the recorded prior occurrence."
    : (input.replyAssignment?.content ??
        (await promotionContent(input.target)));
}

export function assignmentMutationGuard(input: ContentAssignment) {
  if (input.approvedNews !== undefined) {
    const { approvedNews, target } = input;
    return {
      beforeMutation: async () => {
        const fresh = await readApprovedStormNews(
          approvedNews.assignment,
          target.id,
        );
        if (
          fresh.body !== approvedNews.body ||
          fresh.title !== approvedNews.title
        )
          throw new Error("Approved news content changed before publication");
      },
      newsAssignmentId: approvedNews.assignment.occurrenceId,
      approvedNews,
    };
  }
  return input.replyAssignment === undefined
    ? {}
    : {
        beforeMutation: input.replyAssignment.beforeMutation,
        replyText: input.replyAssignment.content,
        beforeRedditNavigation: input.replyAssignment.beforeRedditNavigation,
      };
}
